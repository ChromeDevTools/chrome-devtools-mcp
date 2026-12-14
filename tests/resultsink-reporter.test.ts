// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import type {TestEvent} from 'node:test/reporters';
import sinon from 'sinon';

import type * as ResultsDb from '../../test/conductor/resultsdb.js';

import {
  resultsinkReporter,
  type ResultSinkAdapter,
} from './resultsink-reporter.js';
import {createTempDir} from './utils.js';

const EXPECTED_SOURCE_PATH_PREFIX =
  path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
    ? 'for_agents/'
    : '';

interface RecordedRequest {
  url: string | undefined;
  authorization: string | undefined;
  body: {
    testResults: ResultsDb.TestResult[];
  };
}

async function* toAsyncIterable(
  events: TestEvent[],
): AsyncGenerator<TestEvent> {
  for (const event of events) {
    yield event;
  }
}

function createMockSink(available = true): {
  sink: ResultSinkAdapter;
  sent: ResultsDb.TestResult[];
  flushStub: sinon.SinonStub;
  isolatedOutputStub: sinon.SinonStub;
} {
  const sent: ResultsDb.TestResult[] = [];
  const flushStub = sinon.stub().resolves();
  const isolatedOutputStub = sinon.stub();
  return {
    sink: {
      available: () => available,
      sendTestResult: result => {
        sent.push(result);
      },
      flushTestResults: flushStub,
      writeIsolatedScriptTestOutput: isolatedOutputStub,
    },
    sent,
    flushStub,
    isolatedOutputStub,
  };
}

async function drainReporter(
  events: TestEvent[],
  sink: ResultSinkAdapter,
): Promise<string> {
  let output = '';
  for await (const chunk of resultsinkReporter(toAsyncIterable(events), sink)) {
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
  let savedIsolatedOutput: string | undefined;

  beforeEach(() => {
    savedIsolatedOutput = process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
    delete process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
  });

  afterEach(() => {
    if (savedIsolatedOutput === undefined) {
      delete process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
    } else {
      process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = savedIsolatedOutput;
    }
  });

  it('reports pass, fail, skip, and todo events and skips subtestsFailed suites', async () => {
    const {sink, sent, flushStub} = createMockSink();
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

    await drainReporter(
      [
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
      ],
      sink,
    );

    sinon.assert.calledOnce(flushStub);
    assert.strictEqual(sent.length, 4);
    assert.strictEqual(
      sent[0].testId,
      `${EXPECTED_SOURCE_PATH_PREFIX}tests/daemon/utils.test.ts:outer_suite:passes`,
    );
    assert.deepStrictEqual(sent[0].testIdStructured, {
      moduleName: 'devtools-frontend',
      moduleScheme: 'mocha',
      coarseName: `${EXPECTED_SOURCE_PATH_PREFIX}tests/daemon/`,
      fineName: 'utils.test.ts',
      caseNameComponents: ['outer_suite', 'passes'],
    });
    assert.strictEqual(sent[0].status, 'PASS');
    assert.strictEqual(sent[0].expected, true);
    assert.strictEqual(sent[0].duration, '0.013s');

    assert.strictEqual(sent[1].status, 'FAIL');
    assert.strictEqual(sent[1].expected, false);
    assert.deepStrictEqual(sent[1].testIdStructured?.caseNameComponents, [
      'outer_suite',
      'fails__badly',
    ]);
    assert.ok(
      sent[1].summaryHtml?.includes(
        'expected &lt;foo&gt; &amp; &quot;bar&quot;',
      ),
    );
    assert.strictEqual(sent[2].status, 'SKIP');
    assert.strictEqual(sent[3].status, 'SKIP');
  });

  it('filters synthetic empty-file pass events on POSIX and Windows and strips out/gen prefixes', async () => {
    const {sink, sent} = createMockSink();
    const genForAgents = path.join(
      process.cwd(),
      'out',
      'Release',
      'gen',
      'for_agents',
    );

    await drainReporter(
      [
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
      ],
      sink,
    );

    assert.strictEqual(sent.length, 1);
    assert.strictEqual(
      sent[0].testIdStructured?.coarseName,
      `${EXPECTED_SOURCE_PATH_PREFIX}tests/`,
    );
    assert.strictEqual(sent[0].testIdStructured?.fineName, 'real.test.ts');
  });

  it('reports suite hook failures and file-level load failures and writes isolated output', async () => {
    const {sink, sent, isolatedOutputStub} = createMockSink();
    process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = '/tmp/out.json';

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

    await drainReporter(
      [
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
      ],
      sink,
    );

    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[0].status, 'FAIL');
    assert.strictEqual(sent[1].status, 'FAIL');
    assert.strictEqual(sent[1].testIdStructured?.fineName, 'broken.test.ts');
    sinon.assert.calledOnceWithExactly(isolatedOutputStub, '/tmp/out.json', {
      numFailures: 2,
    });
  });

  it('integrates with run-tests.js and DevTools resultsdb.ts under LUCI_CONTEXT', async () => {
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
      delete childEnv['ISOLATED_SCRIPT_TEST_OUTPUT'];
      delete childEnv['GTEST_SHARD_INDEX'];
      delete childEnv['GTEST_TOTAL_SHARDS'];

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
          result.testIdStructured?.moduleName,
          'devtools-frontend',
        );
        assert.strictEqual(
          result.testIdStructured?.coarseName,
          `${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/`,
        );
        assert.strictEqual(result.testIdStructured?.fineName, 'bytes.test.ts');
      }

      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.version, 3);
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    } finally {
      await sink.close();
    }
  });

  it('uses TestExpectations to determine expected outcomes and numFailures', async () => {
    const {sink, sent, isolatedOutputStub} = createMockSink(true);
    const testFile = path.join(import.meta.dirname, 'utils', 'bytes.test.js');
    const prevOutput = process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
    process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = '/tmp/mock-output.json';

    try {
      const events: TestEvent[] = [
        {
          type: 'test:start',
          data: {name: 'suite', nesting: 0, file: testFile},
        },
        {
          type: 'test:start',
          data: {name: 'expected failure', nesting: 1, file: testFile},
        },
        {
          type: 'test:fail',
          data: {
            name: 'expected failure',
            nesting: 1,
            testNumber: 1,
            file: testFile,
            details: {
              duration_ms: 5,
              error: createTestFailureError('boom'),
            },
          },
        },
        {
          type: 'test:start',
          data: {name: 'unexpected pass', nesting: 1, file: testFile},
        },
        {
          type: 'test:pass',
          data: {
            name: 'unexpected pass',
            nesting: 1,
            testNumber: 2,
            file: testFile,
            details: {duration_ms: 3},
          },
        },
        {
          type: 'test:pass',
          data: {
            name: 'suite',
            nesting: 0,
            testNumber: 1,
            file: testFile,
            details: {duration_ms: 8, type: 'suite'},
          },
        },
      ];

      let output = '';
      for await (const chunk of resultsinkReporter(
        toAsyncIterable(events),
        sink,
        {
          currentPlatform: 'linux',
          expectations: [
            {
              line: `crbug.com/1 [ linux ] ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure [ Failure ]`,
              testName: `${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure`,
              results: ['Failure'],
              platforms: ['linux'],
            },
            {
              line: `crbug.com/1 [ linux ] ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:unexpected_pass [ Failure ]`,
              testName: `${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:unexpected_pass`,
              results: ['Failure'],
              platforms: ['linux'],
            },
          ],
        },
      )) {
        output += chunk;
      }

      assert.ok(output.length > 0);
      assert.ok(
        output.includes(
          `[TestExpectations] Expected failure: ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure`,
        ),
        output,
      );
      assert.ok(
        output.includes(
          `[TestExpectations] Unexpected pass: ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:unexpected_pass`,
        ),
        output,
      );
      assert.ok(
        output.includes(
          '[TestExpectations] 1 unexpected passes! Overriding exit code to 1.',
        ),
        output,
      );
      assert.strictEqual(
        output.includes(
          'All failures were expected! Overriding exit code to 0.',
        ),
        false,
        output,
      );
      assert.strictEqual(sent.length, 2);
      assert.strictEqual(sent[0].status, 'FAIL');
      assert.strictEqual(sent[0].expected, true);
      assert.strictEqual(sent[1].status, 'PASS');
      assert.strictEqual(sent[1].expected, false);
      sinon.assert.calledOnceWithExactly(
        isolatedOutputStub,
        '/tmp/mock-output.json',
        {numFailures: 1},
      );
    } finally {
      if (prevOutput === undefined) {
        delete process.env['ISOLATED_SCRIPT_TEST_OUTPUT'];
      } else {
        process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = prevOutput;
      }
    }
  });

  it('supports dot base reporter and logs expected-failure exit override notice', async () => {
    const {sink, isolatedOutputStub} = createMockSink(false);
    const testFile = path.join(import.meta.dirname, 'utils', 'bytes.test.js');
    process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = '/tmp/mock-dot-output.json';

    const events: TestEvent[] = [
      {
        type: 'test:start',
        data: {name: 'suite', nesting: 0, file: testFile},
      },
      {
        type: 'test:start',
        data: {name: 'expected failure', nesting: 1, file: testFile},
      },
      {
        type: 'test:fail',
        data: {
          name: 'expected failure',
          nesting: 1,
          testNumber: 1,
          file: testFile,
          details: {
            duration_ms: 5,
            error: createTestFailureError('boom'),
          },
        },
      },
      {
        type: 'test:fail',
        data: {
          name: 'suite',
          nesting: 0,
          testNumber: 1,
          file: testFile,
          details: {
            duration_ms: 5,
            type: 'suite',
            error: createTestFailureError(
              '1 subtest failed',
              new Error('1 subtest failed'),
              'subtestsFailed',
            ),
          },
        },
      },
    ];

    let output = '';
    for await (const chunk of resultsinkReporter(
      toAsyncIterable(events),
      sink,
      {
        baseReporter: 'dot',
        currentPlatform: 'linux',
        expectations: [
          {
            line: `crbug.com/1 [ linux ] ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure [ Failure ]`,
            testName: `${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure`,
            results: ['Failure'],
            platforms: ['linux'],
          },
        ],
      },
    )) {
      output += chunk;
    }

    assert.ok(output.includes('X'), output);
    assert.ok(
      output.includes(
        `[TestExpectations] Expected failure: ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:expected_failure`,
      ),
      output,
    );
    assert.ok(
      output.includes(
        '[TestExpectations] All failures were expected! Overriding exit code to 0.',
      ),
      output,
    );
    sinon.assert.calledOnceWithExactly(
      isolatedOutputStub,
      '/tmp/mock-dot-output.json',
      {numFailures: 0},
    );
  });

  it('does not count skipped tests with [ Failure ] expectations in numFailures', async () => {
    const {sink, sent, isolatedOutputStub} = createMockSink(true);
    const testFile = path.join(import.meta.dirname, 'utils', 'bytes.test.js');
    process.env['ISOLATED_SCRIPT_TEST_OUTPUT'] = '/tmp/mock-skip-output.json';

    const events: TestEvent[] = [
      {
        type: 'test:start',
        data: {name: 'suite', nesting: 0, file: testFile},
      },
      {
        type: 'test:start',
        data: {name: 'filtered out failing test', nesting: 1, file: testFile},
      },
      {
        type: 'test:pass',
        data: {
          name: 'filtered out failing test',
          nesting: 1,
          testNumber: 1,
          file: testFile,
          skip: 'test name does not match pattern',
          details: {duration_ms: 0},
        },
      },
      {
        type: 'test:start',
        data: {name: 'selected passing test', nesting: 1, file: testFile},
      },
      {
        type: 'test:pass',
        data: {
          name: 'selected passing test',
          nesting: 1,
          testNumber: 2,
          file: testFile,
          details: {duration_ms: 3},
        },
      },
      {
        type: 'test:pass',
        data: {
          name: 'suite',
          nesting: 0,
          testNumber: 1,
          file: testFile,
          details: {duration_ms: 3, type: 'suite'},
        },
      },
    ];

    for await (const chunk of resultsinkReporter(
      toAsyncIterable(events),
      sink,
      {
        currentPlatform: 'linux',
        expectations: [
          {
            line: `crbug.com/1 [ linux ] ${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:filtered_out_failing_test [ Failure ]`,
            testName: `${EXPECTED_SOURCE_PATH_PREFIX}tests/utils/bytes.test.ts:suite:filtered_out_failing_test`,
            results: ['Failure'],
            platforms: ['linux'],
          },
        ],
      },
    )) {
      // Drain reporter output.
      void chunk;
    }

    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[0].status, 'SKIP');
    assert.strictEqual(sent[0].expected, false);
    assert.strictEqual(sent[1].status, 'PASS');
    assert.strictEqual(sent[1].expected, true);
    sinon.assert.calledOnceWithExactly(
      isolatedOutputStub,
      '/tmp/mock-skip-output.json',
      {numFailures: 0},
    );
  });
});
