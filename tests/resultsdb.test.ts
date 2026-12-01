/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {
  buildResultSinkTestResult,
  DEFAULT_MODULE_NAME,
  formatSummaryHtml,
  getSinkData,
  ResultSinkClient,
  type ResultSinkTestResult,
  writeIsolatedScriptTestOutput,
} from './resultsdb.js';
import {createTempDir} from './utils.js';

interface RecordedRequest {
  url: string | undefined;
  authorization: string | undefined;
  body: {
    testResults: ResultSinkTestResult[];
  };
}

async function startMockResultSink(): Promise<{
  port: number;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => {
      raw += String(chunk);
    });
    req.on('end', () => {
      requests.push({
        url: req.url,
        authorization: req.headers.authorization,
        body: JSON.parse(raw),
      });
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end('{}');
    });
  });

  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address === 'object');

  return {
    port: address.port,
    requests,
    close: async () => {
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

describe('resultsdb', () => {
  let savedLuciContext: string | undefined;

  beforeEach(() => {
    savedLuciContext = process.env['LUCI_CONTEXT'];
    delete process.env['LUCI_CONTEXT'];
  });

  afterEach(() => {
    if (savedLuciContext === undefined) {
      delete process.env['LUCI_CONTEXT'];
    } else {
      process.env['LUCI_CONTEXT'] = savedLuciContext;
    }
  });

  it('returns null from getSinkData when LUCI_CONTEXT is unset or lacks result_sink', () => {
    assert.strictEqual(getSinkData(), null);

    using dir = createTempDir('resultsdb-nosink-');
    const luciContextPath = path.join(dir.path, 'luci_context.json');
    fs.writeFileSync(luciContextPath, JSON.stringify({}));
    process.env['LUCI_CONTEXT'] = luciContextPath;
    assert.strictEqual(getSinkData(), null);
  });

  it('rewrites localhost to 127.0.0.1 in getSinkData', () => {
    using dir = createTempDir('resultsdb-sink-');
    const luciContextPath = path.join(dir.path, 'luci_context.json');
    fs.writeFileSync(
      luciContextPath,
      JSON.stringify({
        result_sink: {
          address: 'localhost:12345',
          auth_token: 'tok',
        },
      }),
    );
    process.env['LUCI_CONTEXT'] = luciContextPath;

    assert.deepStrictEqual(getSinkData(), {
      url: 'http://127.0.0.1:12345/prpc/luci.resultsink.v1.Sink/ReportTestResults',
      authToken: 'tok',
    });
  });

  it('escapes HTML and truncates summaryHtml to 4096 UTF-8 bytes', () => {
    const simple = formatSummaryHtml('expected <foo> & "bar"');
    assert.strictEqual(
      simple,
      '<pre>expected &lt;foo&gt; &amp; &quot;bar&quot;</pre>',
    );

    const oversized = formatSummaryHtml('<'.repeat(5000));
    assert.ok(Buffer.byteLength(oversized, 'utf8') <= 4096);
    assert.ok(oversized.startsWith('<pre>'));
    assert.ok(oversized.endsWith('</pre>'));
  });

  it('truncates long testIds by UTF-8 bytes in sync with testIdStructured', () => {
    const result = buildResultSinkTestResult({
      moduleName: DEFAULT_MODULE_NAME,
      sourcePath: 'tests/long.test.ts',
      caseNameComponents: ['suite', 'é:'.repeat(300)],
      status: 'PASS',
      expected: true,
      durationMs: 12.5,
    });

    assert.ok(Buffer.byteLength(result.testId, 'utf8') <= 512);
    assert.ok(!/(^|[^\\])(\\\\)*\\$/.test(result.testId));

    const flatEscape = (s: string) => s.replace(/([!#:\\])/g, '\\$1');
    const expectedTestId = `:chrome-devtools-mcp!mocha:tests/:long.test.ts#${result.testIdStructured.caseNameComponents.map(flatEscape).join(':')}`;
    assert.strictEqual(result.testId, expectedTestId);
    assert.strictEqual(result.duration, '0.013s');
  });

  it('batches test results in chunks of 50 and flushes remaining items', async () => {
    const sink = await startMockResultSink();
    try {
      const client = new ResultSinkClient({
        url: `http://127.0.0.1:${sink.port}/prpc/luci.resultsink.v1.Sink/ReportTestResults`,
        authToken: 'batch-tok',
      });
      assert.strictEqual(client.enabled, true);

      for (let i = 0; i < 52; i++) {
        await client.report(
          buildResultSinkTestResult({
            moduleName: DEFAULT_MODULE_NAME,
            sourcePath: 'tests/batch.test.ts',
            caseNameComponents: [`case ${i}`],
            status: 'PASS',
            expected: true,
            durationMs: 1,
          }),
        );
      }
      await client.flush();

      assert.strictEqual(sink.requests.length, 2);
      assert.strictEqual(
        sink.requests[0].url,
        '/prpc/luci.resultsink.v1.Sink/ReportTestResults',
      );
      assert.strictEqual(
        sink.requests[0].authorization,
        'ResultSink batch-tok',
      );
      assert.strictEqual(sink.requests[0].body.testResults.length, 50);
      assert.strictEqual(sink.requests[1].body.testResults.length, 2);
    } finally {
      await sink.close();
    }
  });

  it('writes JSON Test Results Format v3 in writeIsolatedScriptTestOutput', () => {
    using dir = createTempDir('resultsdb-isolated-');
    const outputPath = path.join(dir.path, 'nested', 'output.json');
    writeIsolatedScriptTestOutput(outputPath, {
      numFailures: 2,
      interrupted: true,
    });

    const parsed = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    assert.strictEqual(parsed.version, 3);
    assert.strictEqual(parsed.interrupted, true);
    assert.strictEqual(parsed.num_failures_by_type.FAIL, 2);
  });
});
