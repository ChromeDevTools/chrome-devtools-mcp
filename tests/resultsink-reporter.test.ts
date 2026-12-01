/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import type {TestEvent} from 'node:test/reporters';

import type {ResultSinkTestResult} from './resultsdb.js';
import {resultsinkReporter} from './resultsink-reporter.js';
import {createTempDir} from './utils.js';

interface RecordedRequest {
  url: string | undefined;
  authorization: string | undefined;
  body: {
    testResults: ResultSinkTestResult[];
  };
}

async function* toAsyncIterable(
  events: TestEvent[],
): AsyncGenerator<TestEvent> {
  for (const event of events) {
    yield event;
  }
}

async function drainReporter(events: TestEvent[]): Promise<string> {
  let output = '';
  for await (const chunk of resultsinkReporter(toAsyncIterable(events))) {
    output += chunk;
  }
  return output;
}

function createTestFailureError(
  message: string,
  cause: Error = new Error(message),
  failureType?: string,
): Error & {cause: Error; failureType?: string} {
  return Object.assign(new Error(message), {
    cause,
    ...(failureType ? {failureType} : {}),
  });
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

describe('resultsink-reporter', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LUCI_CONTEXT',
    'CHROME_DEVTOOLS_MCP_RESULTSINK_MODULE',
    'ISOLATED_SCRIPT_TEST_OUTPUT',
  ];

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('reports pass, fail, skip, and todo events and skips subtestsFailed suites', async () => {
    using dir = createTempDir('resultsink-reporter-');
    const sink = await startMockResultSink();
    try {
      const luciContextPath = path.join(dir.path, 'luci_context.json');
      fs.writeFileSync(
        luciContextPath,
        JSON.stringify({
          result_sink: {
            address: `localhost:${sink.port}`,
            auth_token: 'secret-token',
          },
        }),
      );
      process.env['LUCI_CONTEXT'] = luciContextPath;

      const testFile = path.join(
        process.cwd(),
        'out',
        'Default',
        'gen',
        'tests',
        'daemon',
        'utils.test.js',
      );
      const failureError = createTestFailureError(
        'outer error',
        new Error('expected <foo> & "bar"'),
      );

      await drainReporter([
        {
          type: 'test:start',
          data: {name: 'outer suite', nesting: 0, file: testFile},
        },
        {
          type: 'test:start',
          data: {name: 'passes', nesting: 1, file: testFile},
        },
        {
          type: 'test:pass',
          data: {
            name: 'passes',
            nesting: 1,
            file: testFile,
            testNumber: 1,
            details: {duration_ms: 12.5},
          },
        },
        {
          type: 'test:start',
          data: {name: 'fails: badly', nesting: 1, file: testFile},
        },
        {
          type: 'test:fail',
          data: {
            name: 'fails: badly',
            nesting: 1,
            file: testFile,
            testNumber: 2,
            details: {duration_ms: 42, error: failureError},
          },
        },
        {
          type: 'test:start',
          data: {name: 'skipped test', nesting: 1, file: testFile},
        },
        {
          type: 'test:pass',
          data: {
            name: 'skipped test',
            nesting: 1,
            file: testFile,
            testNumber: 3,
            skip: true,
            details: {duration_ms: 0},
          },
        },
        {
          type: 'test:start',
          data: {name: 'todo test', nesting: 1, file: testFile},
        },
        {
          type: 'test:pass',
          data: {
            name: 'todo test',
            nesting: 1,
            file: testFile,
            testNumber: 4,
            todo: 'not implemented',
            details: {duration_ms: 0},
          },
        },
        {
          type: 'test:fail',
          data: {
            name: 'outer suite',
            nesting: 0,
            file: testFile,
            testNumber: 1,
            details: {
              duration_ms: 55,
              type: 'suite',
              error: createTestFailureError(
                '1 subtest failed',
                new Error('1 subtest failed'),
                'subtestsFailed',
              ),
            },
          },
        },
      ]);

      assert.strictEqual(sink.requests.length, 1);
      const results = sink.requests[0].body.testResults;
      assert.strictEqual(results.length, 4);
      assert.deepStrictEqual(results[0], {
        testId:
          ':chrome-devtools-mcp!mocha:tests/daemon/:utils.test.ts#outer suite:passes',
        testIdStructured: {
          moduleName: 'chrome-devtools-mcp',
          moduleScheme: 'mocha',
          coarseName: 'tests/daemon/',
          fineName: 'utils.test.ts',
          caseNameComponents: ['outer suite', 'passes'],
        },
        status: 'PASS',
        expected: true,
        duration: '0.013s',
      });
      assert.strictEqual(results[1].status, 'FAIL');
      assert.strictEqual(results[1].expected, false);
      assert.ok(
        results[1].summaryHtml?.includes(
          'expected &lt;foo&gt; &amp; &quot;bar&quot;',
        ),
      );
      assert.strictEqual(results[2].status, 'SKIP');
      assert.strictEqual(results[3].status, 'SKIP');
    } finally {
      await sink.close();
    }
  });

  it('filters synthetic empty-file pass events on POSIX and Windows and strips out/gen prefixes', async () => {
    using dir = createTempDir('resultsink-gendir-');
    const sink = await startMockResultSink();
    try {
      const luciContextPath = path.join(dir.path, 'luci_context.json');
      fs.writeFileSync(
        luciContextPath,
        JSON.stringify({
          result_sink: {
            address: `127.0.0.1:${sink.port}`,
            auth_token: 'tok',
          },
        }),
      );
      process.env['LUCI_CONTEXT'] = luciContextPath;

      const genForAgents = path.join(
        process.cwd(),
        'out',
        'Release',
        'gen',
        'for_agents',
      );
      await drainReporter([
        {
          type: 'test:pass',
          data: {
            name: 'tests/empty.test.js',
            nesting: 0,
            file: path.join(genForAgents, 'tests', 'empty.test.js'),
            testNumber: 1,
            details: {duration_ms: 1},
          },
        },
        {
          type: 'test:pass',
          data: {
            name: 'tests/win-empty.test.js',
            nesting: 0,
            file: 'C:\\repo\\out\\Default\\gen\\tests\\win-empty.test.js',
            testNumber: 2,
            details: {duration_ms: 1},
          },
        },
        {
          type: 'test:pass',
          data: {
            name: 'works',
            nesting: 0,
            file: path.join(genForAgents, 'tests', 'real.test.js'),
            testNumber: 3,
            details: {duration_ms: 5},
          },
        },
      ]);

      assert.strictEqual(sink.requests.length, 1);
      assert.strictEqual(sink.requests[0].body.testResults.length, 1);
      assert.strictEqual(
        sink.requests[0].body.testResults[0].testIdStructured.coarseName,
        'tests/',
      );
      assert.strictEqual(
        sink.requests[0].body.testResults[0].testIdStructured.fineName,
        'real.test.ts',
      );
    } finally {
      await sink.close();
    }
  });

  it('reports suite hook failures and file-level load failures and writes isolated output', async () => {
    using dir = createTempDir('resultsink-failures-');
    const sink = await startMockResultSink();
    try {
      const luciContextPath = path.join(dir.path, 'luci_context.json');
      const outputPath = path.join(dir.path, 'output.json');
      fs.writeFileSync(
        luciContextPath,
        JSON.stringify({
          result_sink: {
            address: `127.0.0.1:${sink.port}`,
            auth_token: 'tok',
          },
        }),
      );
      process.env['LUCI_CONTEXT'] = luciContextPath;
      process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = outputPath;

      const hookFile = path.join(
        process.cwd(),
        'out',
        'Default',
        'gen',
        'tests',
        'hook.test.js',
      );
      const brokenFile = path.join(
        process.cwd(),
        'out',
        'Default',
        'gen',
        'tests',
        'broken.test.js',
      );

      await drainReporter([
        {
          type: 'test:start',
          data: {
            name: 'suite with failing before hook',
            nesting: 0,
            file: hookFile,
          },
        },
        {
          type: 'test:fail',
          data: {
            name: 'suite with failing before hook',
            nesting: 0,
            file: hookFile,
            testNumber: 1,
            details: {
              duration_ms: 5,
              type: 'suite',
              error: createTestFailureError(
                'before hook failed',
                new Error('before hook failed'),
                'hookFailed',
              ),
            },
          },
        },
        {
          type: 'test:fail',
          data: {
            name: 'tests/broken.test.js',
            nesting: 0,
            file: brokenFile,
            testNumber: 1,
            details: {
              duration_ms: 2,
              error: createTestFailureError('SyntaxError: unexpected token'),
            },
          },
        },
      ]);

      assert.strictEqual(sink.requests.length, 1);
      const results = sink.requests[0].body.testResults;
      assert.strictEqual(results.length, 2);
      assert.strictEqual(results[0].status, 'FAIL');
      assert.strictEqual(results[1].status, 'FAIL');
      assert.strictEqual(
        results[1].testIdStructured.fineName,
        'broken.test.ts',
      );

      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 2);
    } finally {
      await sink.close();
    }
  });

  it('integrates with run-tests.js under LUCI_CONTEXT and --isolated-script-test-output', async () => {
    using dir = createTempDir('resultsink-e2e-');
    const sink = await startMockResultSink();
    try {
      const luciContextPath = path.join(dir.path, 'luci_context.json');
      const outputPath = path.join(dir.path, 'isolated-output.json');
      fs.writeFileSync(
        luciContextPath,
        JSON.stringify({
          result_sink: {
            address: `127.0.0.1:${sink.port}`,
            auth_token: 'e2e-token',
          },
        }),
      );

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        LUCI_CONTEXT: luciContextPath,
      };
      delete childEnv['NODE_TEST_CONTEXT'];

      const {exitCode, stderr} = await new Promise<{
        exitCode: number | null;
        stderr: string;
      }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            path.join(import.meta.dirname, 'run-tests.js'),
            `--isolated-script-test-output=${outputPath}`,
            'tests/utils/bytes.test.ts',
          ],
          {
            cwd: process.cwd(),
            stdio: 'pipe',
            env: childEnv,
          },
        );
        let stderrText = '';
        child.stdout.resume();
        child.stderr.on('data', chunk => {
          stderrText += String(chunk);
        });
        child.on('error', reject);
        child.on('close', code => {
          resolve({exitCode: code, stderr: stderrText});
        });
      });

      assert.strictEqual(exitCode, 0, stderr);
      assert.ok(sink.requests.length >= 1);
      const allResults = sink.requests.flatMap(r => r.body.testResults);
      assert.ok(allResults.length > 0);
      assert.strictEqual(
        sink.requests[0].authorization,
        'ResultSink e2e-token',
      );
      for (const result of allResults) {
        assert.strictEqual(result.status, 'PASS');
        assert.strictEqual(result.expected, true);
        assert.strictEqual(
          result.testIdStructured.moduleName,
          'chrome-devtools-mcp',
        );
        assert.strictEqual(result.testIdStructured.coarseName, 'tests/utils/');
        assert.strictEqual(result.testIdStructured.fineName, 'bytes.test.ts');
      }

      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.version, 3);
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    } finally {
      await sink.close();
    }
  });
});
