// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import path from 'node:path';
import {dot, spec, type TestEvent} from 'node:test/reporters';

import {escapeTestIdBlock} from '../../front_end/testing/TestIdGeneration.js';
import {platform} from '../../test/conductor/platform.js';
import * as ResultsDb from '../../test/conductor/resultsdb.js';
import {
  type Expectation,
  isExpectedOutcome,
  loadExpectationsFile,
  type Platform,
} from '../../test/conductor/test_expectations_matcher.js';

export interface ResultSinkReporterOptions {
  expectations?: readonly Expectation[];
  currentPlatform?: Platform;
  baseReporter?: 'spec' | 'dot';
}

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
  options: ResultSinkReporterOptions = {},
): AsyncGenerator<string, void, unknown> {
  const isolatedOutputPath = process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
  const expectations =
    options.expectations ??
    (process.env['TEST_EXPECTATIONS_PATH']
      ? loadExpectationsFile(process.env['TEST_EXPECTATIONS_PATH'])
      : []);
  const currentPlatform = options.currentPlatform ?? platform;
  const baseReporter: 'spec' | 'dot' =
    options.baseReporter ??
    (process.env['RESULTSINK_BASE_REPORTER'] === 'dot' ? 'dot' : 'spec');
  const fileSuites = new Map<string, Array<string | undefined>>();
  let numFailures = 0;
  let expectedFailuresCount = 0;
  let unexpectedPassesCount = 0;

  const handleEvent = (event: TestEvent): string | undefined => {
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
      return undefined;
    }

    if (event.type !== 'test:pass' && event.type !== 'test:fail') {
      return undefined;
    }

    const {data} = event;

    if (data.details.type === 'suite') {
      if (
        event.type === 'test:pass' ||
        isSubtestsFailedError(event.data.details.error)
      ) {
        return undefined;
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
      return undefined;
    }

    const isSkipped =
      (data.skip !== undefined && data.skip !== false) ||
      (data.todo !== undefined && data.todo !== false);
    const status: 'PASS' | 'FAIL' | 'SKIP' = isSkipped
      ? 'SKIP'
      : event.type === 'test:pass'
        ? 'PASS'
        : 'FAIL';

    let exactTestId: string | undefined;
    let coarseName = '';
    let fineName = '';
    let caseName = '';
    let caseNameComponents: string[] = [];

    if (data.file) {
      const stack = fileSuites.get(data.file) ?? [];
      caseNameComponents = [
        ...stack
          .slice(0, data.nesting)
          .filter((entry): entry is string => entry !== undefined),
        data.name,
      ].map(c => escapeTestIdBlock(c.normalize('NFC')));

      const sourcePath = resolveSourcePath(data.file);
      const dir = path.posix.dirname(sourcePath);
      coarseName = dir === '.' ? '' : dir.endsWith('/') ? dir : `${dir}/`;
      fineName = path.posix.basename(sourcePath);
      caseName = caseNameComponents.join(':');
      exactTestId = `${coarseName}${fineName}:${caseName}`;
    }

    const expected = exactTestId
      ? isExpectedOutcome({
          exactTestId,
          success: status === 'PASS',
          skipped: status === 'SKIP',
          expectations,
          currentPlatform,
        })
      : status !== 'FAIL';

    let notice: string | undefined;
    if (!expected && status !== 'SKIP') {
      numFailures++;
    }
    if (status === 'FAIL' && expected && exactTestId) {
      expectedFailuresCount++;
      notice = `\n[TestExpectations] Expected failure: ${exactTestId}\n`;
    } else if (status === 'PASS' && !expected && exactTestId) {
      unexpectedPassesCount++;
      notice = `\n[TestExpectations] Unexpected pass: ${exactTestId}\n`;
    }

    if (!sink.available() || !exactTestId) {
      return notice;
    }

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
    return notice;
  };

  // Compose Node's built-in reporter so only one --test-reporter is
  // registered; with multiple reporters, --test-force-exit exits as soon as
  // the synchronous built-in reporter finishes, cutting off ResultSink flushes.
  if (baseReporter === 'dot') {
    const pendingNotices: string[] = [];
    async function* tapEvents(): AsyncGenerator<TestEvent> {
      for await (const event of source) {
        const notice = handleEvent(event);
        if (notice) {
          pendingNotices.push(notice);
        }
        yield event;
      }
    }
    for await (const chunk of dot(tapEvents())) {
      yield chunk;
      while (pendingNotices.length > 0) {
        const notice = pendingNotices.shift();
        if (notice !== undefined) {
          yield notice;
        }
      }
    }
    for (const notice of pendingNotices) {
      yield notice;
    }
  } else {
    const specStream = new spec();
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
      const notice = handleEvent(event);
      if (notice) {
        yield notice;
      }
    }

    specStream.end();
    for await (const chunk of specStream) {
      yield typeof chunk === 'string' ? chunk : String(chunk);
    }
  }

  if (expectedFailuresCount > 0 && numFailures === 0) {
    yield '\n[TestExpectations] All failures were expected! Overriding exit code to 0.\n';
  }
  if (unexpectedPassesCount > 0) {
    yield `\n[TestExpectations] ${unexpectedPassesCount} unexpected passes! Overriding exit code to 1.\n`;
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
