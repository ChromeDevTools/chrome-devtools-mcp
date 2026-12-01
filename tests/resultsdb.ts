/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';

export interface SinkData {
  url: string;
  authToken: string;
}

export interface ResultSinkTestResult {
  testId: string;
  testIdStructured: {
    moduleName: string;
    moduleScheme: string;
    coarseName: string;
    fineName: string;
    caseNameComponents: string[];
  };
  status: 'PASS' | 'FAIL' | 'SKIP';
  expected: boolean;
  duration: string;
  summaryHtml?: string;
}

export interface BuildTestResultOptions {
  moduleName: string;
  sourcePath: string;
  caseNameComponents: string[];
  status: 'PASS' | 'FAIL' | 'SKIP';
  expected: boolean;
  durationMs: number;
  errorMessage?: string;
}

export const DEFAULT_MODULE_NAME = 'chrome-devtools-mcp';
const MODULE_SCHEME = 'mocha';
const MAX_BATCH_SIZE = 50;
const MAX_TEST_ID_BYTES = 512;
const MAX_SUMMARY_HTML_BYTES = 4096;
const RESULTSINK_TIMEOUT_MS = 5000;

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
});

export function getSinkData(): SinkData | null {
  const luciContextPath = process.env['LUCI_CONTEXT'];
  if (!luciContextPath) {
    return null;
  }
  try {
    const luciConfig = fs.readFileSync(luciContextPath, 'utf8');
    const parsed: unknown = JSON.parse(luciConfig);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('result_sink' in parsed)
    ) {
      return null;
    }
    const sink: unknown = parsed.result_sink;
    if (
      typeof sink !== 'object' ||
      sink === null ||
      !('address' in sink) ||
      !('auth_token' in sink) ||
      typeof sink.address !== 'string' ||
      typeof sink.auth_token !== 'string'
    ) {
      return null;
    }
    // Force IPv4 127.0.0.1 instead of localhost to avoid macOS IPv6 hangs
    // against rdb-stream, which binds to IPv4 only.
    const address = sink.address.startsWith('localhost:')
      ? sink.address.replace('localhost:', '127.0.0.1:')
      : sink.address;
    return {
      url: `http://${address}/prpc/luci.resultsink.v1.Sink/ReportTestResults`,
      authToken: sink.auth_token,
    };
  } catch (err) {
    console.error('Failed to read ResultSink config from LUCI_CONTEXT', err);
    return null;
  }
}

function escapeHtml(unsafe: string): string {
  return unsafe
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function formatSummaryHtml(rawMessage: string): string {
  const prefix = '<pre>';
  const suffix = '</pre>';
  const maxBodyBytes =
    MAX_SUMMARY_HTML_BYTES -
    Buffer.byteLength(prefix, 'utf8') -
    Buffer.byteLength(suffix, 'utf8');
  const escaped = escapeHtml(rawMessage);
  if (Buffer.byteLength(escaped, 'utf8') <= maxBodyBytes) {
    return `${prefix}${escaped}${suffix}`;
  }

  let body = '';
  let byteLength = 0;
  for (const {segment} of graphemeSegmenter.segment(rawMessage)) {
    const escapedSegment = escapeHtml(segment);
    const segmentBytes = Buffer.byteLength(escapedSegment, 'utf8');
    if (byteLength + segmentBytes > maxBodyBytes) {
      break;
    }
    body += escapedSegment;
    byteLength += segmentBytes;
  }
  return `${prefix}${body}${suffix}`;
}

function flatEscape(value: string): string {
  return value.replace(/([!#:\\])/g, '\\$1');
}

export function truncateComponentsForTestId(
  prefix: string,
  components: string[],
  maxBytes: number = MAX_TEST_ID_BYTES,
): {components: string[]; testId: string} {
  const remainingBudget = maxBytes - Buffer.byteLength(prefix, 'utf8');
  if (remainingBudget <= 0) {
    return {components: [], testId: prefix};
  }

  const keptComponents: string[] = [];
  const escapedParts: string[] = [];
  let usedBytes = 0;

  for (const component of components) {
    const separatorBytes = keptComponents.length > 0 ? 1 : 0;
    const escapedFull = flatEscape(component);
    const fullBytes = Buffer.byteLength(escapedFull, 'utf8');
    if (usedBytes + separatorBytes + fullBytes <= remainingBudget) {
      keptComponents.push(component);
      escapedParts.push(escapedFull);
      usedBytes += separatorBytes + fullBytes;
      continue;
    }

    if (usedBytes + separatorBytes >= remainingBudget) {
      break;
    }

    let truncatedRaw = '';
    let truncatedEscaped = '';
    let componentBytes = 0;
    const availableForComponent = remainingBudget - usedBytes - separatorBytes;
    for (const {segment} of graphemeSegmenter.segment(component)) {
      const escapedSegment = flatEscape(segment);
      const segmentBytes = Buffer.byteLength(escapedSegment, 'utf8');
      if (componentBytes + segmentBytes > availableForComponent) {
        break;
      }
      truncatedRaw += segment;
      truncatedEscaped += escapedSegment;
      componentBytes += segmentBytes;
    }
    if (truncatedRaw.length > 0) {
      keptComponents.push(truncatedRaw);
      escapedParts.push(truncatedEscaped);
    }
    break;
  }

  return {
    components: keptComponents,
    testId: `${prefix}${escapedParts.join(':')}`,
  };
}

export function buildResultSinkTestResult(
  options: BuildTestResultOptions,
): ResultSinkTestResult {
  const dir = path.posix.dirname(options.sourcePath);
  const coarseName = dir === '.' ? '' : dir.endsWith('/') ? dir : `${dir}/`;
  const fineName = path.posix.basename(options.sourcePath);

  const testIdPrefix = `:${options.moduleName}!${MODULE_SCHEME}:${flatEscape(coarseName)}:${flatEscape(fineName)}#`;
  const {components, testId} = truncateComponentsForTestId(
    testIdPrefix,
    options.caseNameComponents,
  );

  const result: ResultSinkTestResult = {
    testId,
    testIdStructured: {
      moduleName: options.moduleName,
      moduleScheme: MODULE_SCHEME,
      coarseName,
      fineName,
      caseNameComponents: components,
    },
    status: options.status,
    expected: options.expected,
    duration: `${(options.durationMs / 1000).toFixed(3)}s`,
  };

  if (options.errorMessage !== undefined) {
    result.summaryHtml = formatSummaryHtml(options.errorMessage);
  }

  return result;
}

export class ResultSinkClient {
  #sinkData: SinkData | null;
  #pending: ResultSinkTestResult[] = [];

  constructor(sinkData: SinkData | null = getSinkData()) {
    this.#sinkData = sinkData;
  }

  get enabled(): boolean {
    return this.#sinkData !== null;
  }

  async report(result: ResultSinkTestResult): Promise<void> {
    if (!this.#sinkData) {
      return;
    }
    this.#pending.push(result);
    if (this.#pending.length >= MAX_BATCH_SIZE) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (!this.#sinkData || this.#pending.length === 0) {
      return;
    }
    const batch = this.#pending;
    this.#pending = [];
    try {
      const response = await fetch(this.#sinkData.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `ResultSink ${this.#sinkData.authToken}`,
        },
        body: JSON.stringify({testResults: batch}),
        signal: AbortSignal.timeout(RESULTSINK_TIMEOUT_MS),
      });
      if (!response.ok) {
        console.error(
          `Failed to post to ResultSink: ${response.status} ${response.statusText}`,
          await response.text(),
        );
      }
    } catch (err) {
      console.error('Failed to post to ResultSink', err);
    }
  }
}

export function writeIsolatedScriptTestOutput(
  outputPath: string,
  {
    numFailures,
    interrupted = false,
  }: {numFailures: number; interrupted?: boolean},
): void {
  const resolvedPath = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedPath), {recursive: true});
  const data = {
    version: 3,
    interrupted,
    path_delimiter: '/',
    seconds_since_epoch: Date.now() / 1000,
    num_failures_by_type: {
      FAIL: numFailures,
    },
    tests: {},
  };
  fs.writeFileSync(resolvedPath, JSON.stringify(data, null, 2));
}
