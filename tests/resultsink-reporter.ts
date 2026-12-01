/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import path from 'node:path';
import {spec, type TestEvent} from 'node:test/reporters';

import * as ResultsDb from '../third_party/devtools-frontend/test/conductor/resultsdb.js';

export interface ResultSinkAdapter {
  available: () => boolean;
  sendTestResult: (result: ResultsDb.TestResult) => void;
  flushTestResults: () => Promise<void>;
  writeIsolatedScriptTestOutput: (
    outputPath: string,
    options: {numFailures: number; interrupted?: boolean},
  ) => void;
}

const genDir = path.resolve(import.meta.dirname, '..');
const sourcePathPrefix =
  path.basename(genDir) === 'for_agents' ? 'for_agents/' : '';

function escapeHtml(unsafe: string): string {
  return unsafe
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function extractErrorInfo(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('cause' in error && error.cause !== undefined) {
      const causeInfo = extractErrorInfo(error.cause);
      if (causeInfo) {
        return causeInfo;
      }
    }
    if ('stack' in error && typeof error.stack === 'string' && error.stack) {
      return error.stack;
    }
    if (
      'message' in error &&
      typeof error.message === 'string' &&
      error.message
    ) {
      return error.message;
    }
    if ('name' in error && typeof error.name === 'string' && error.name) {
      return error.name;
    }
  }
  return String(error);
}

function isSubtestsFailedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'failureType' in error &&
    error.failureType === 'subtestsFailed'
  );
}

function resolveSourcePath(file: string): string {
  const relToGen = path.relative(genDir, file).replaceAll('\\', '/');
  const sourcePath = relToGen.startsWith('..')
    ? path
        .relative(process.cwd(), file)
        .replaceAll('\\', '/')
        .replace(
          /^(?:\.\.\/)*out\/[^/]+\/gen\/(?:third_party\/devtools-frontend\/src\/)?(?:for_agents\/)?/,
          '',
        )
    : relToGen;
  return `${sourcePathPrefix}${sourcePath.replace(/\.js$/, '.ts')}`;
}

export async function* resultsinkReporter(
  source: AsyncIterable<TestEvent>,
  sink: ResultSinkAdapter = ResultsDb,
): AsyncGenerator<string, void, unknown> {
  const isolatedOutputPath = process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
  // Compose Node's built-in spec reporter so only one --test-reporter is
  // registered; with multiple reporters, --test-force-exit exits as soon as
  // the synchronous spec reporter finishes, cutting off ResultSink flushes.
  const specStream = new spec();
  const fileSuites = new Map<string, Array<string | undefined>>();
  let numFailures = 0;

  const drainSpec = (): string[] => {
    const chunks: string[] = [];
    for (
      let chunk: unknown = specStream.read();
      chunk !== null;
      chunk = specStream.read()
    ) {
      chunks.push(typeof chunk === 'string' ? chunk : String(chunk));
    }
    return chunks;
  };

  for await (const event of source) {
    specStream.write(event);
    for (const chunk of drainSpec()) {
      yield chunk;
    }

    if (event.type === 'test:start') {
      const {data} = event;
      if (data.file) {
        let suiteStack = fileSuites.get(data.file);
        if (!suiteStack) {
          suiteStack = [];
          fileSuites.set(data.file, suiteStack);
        }
        suiteStack[data.nesting] = data.name;
      }
    }

    if (event.type === 'test:pass' || event.type === 'test:fail') {
      const {data} = event;

      if (data.details.type === 'suite') {
        if (
          event.type === 'test:pass' ||
          isSubtestsFailedError(event.data.details.error)
        ) {
          continue;
        }
      }

      // Filter out synthetic file-level test events for files with no tests.
      if (
        event.type === 'test:pass' &&
        data.nesting === 0 &&
        /\.test\.js$/.test(data.name) &&
        data.file &&
        data.file
          .replaceAll('\\', '/')
          .endsWith(data.name.replaceAll('\\', '/').replace(/^[./]+/, ''))
      ) {
        continue;
      }

      const isSkipped =
        (data.skip !== undefined && data.skip !== false) ||
        (data.todo !== undefined && data.todo !== false);
      const status: 'PASS' | 'FAIL' | 'SKIP' = isSkipped
        ? 'SKIP'
        : event.type === 'test:pass'
          ? 'PASS'
          : 'FAIL';
      const expected = status !== 'FAIL';

      if (status === 'FAIL') {
        numFailures++;
      }

      if (!sink.available() || !data.file) {
        continue;
      }

      const stack = fileSuites.get(data.file) ?? [];
      const caseNameComponents = [
        ...stack
          .slice(0, data.nesting)
          .filter((entry): entry is string => entry !== undefined),
        data.name,
      ].map(c => c.replace(/[\r\n]+/g, ' ').normalize('NFC'));

      const sourcePath = resolveSourcePath(data.file);
      const dir = path.posix.dirname(sourcePath);
      const coarseName = dir === '.' ? '' : dir.endsWith('/') ? dir : `${dir}/`;
      const fineName = path.posix.basename(sourcePath);
      const caseName = caseNameComponents.join(':');
      const exactTestId = `${coarseName}${fineName}:${caseName}`;
      const durationMs = data.details.duration_ms || 0;

      const properties = ResultsDb.buildTestProperties(
        exactTestId,
        coarseName,
        fineName,
        caseName,
      );
      const testResult: ResultsDb.TestResult = {
        ...properties,
        testIdStructured: {
          ...properties.testIdStructured,
          caseNameComponents,
        },
        status,
        expected,
        duration: `${(durationMs / 1000).toFixed(3)}s`,
      };

      if (status === 'FAIL' && event.type === 'test:fail') {
        testResult.summaryHtml = `<pre>${escapeHtml(extractErrorInfo(event.data.details.error))}</pre>`;
      }

      sink.sendTestResult(testResult);
    }
  }

  specStream.end();
  for await (const chunk of specStream) {
    yield typeof chunk === 'string' ? chunk : String(chunk);
  }

  await sink.flushTestResults();

  if (isolatedOutputPath) {
    sink.writeIsolatedScriptTestOutput(isolatedOutputPath, {numFailures});
  }
}

// eslint-disable-next-line no-restricted-syntax -- Node's --test-reporter API requires a default export.
export default async function* defaultResultsinkReporter(
  source: AsyncIterable<TestEvent>,
): AsyncGenerator<string, void, unknown> {
  yield* resultsinkReporter(source, ResultsDb);
}
