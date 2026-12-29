// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {runCli} from '../../src/daemon/chrome-devtools-cli.js';
import type {DaemonStatusResult} from '../../src/daemon/types.js';
import type {CallToolResult} from '../../src/third_party/index.js';
import {VERSION} from '../../src/version.js';

import {createCliMocks} from './cli-mocks.js';

const SESSION_ID = 'aabbccdd-1122-3344-5566-77889900aabb';

describe('chrome-devtools CLI', () => {
  describe('argument errors', () => {
    for (const {name, args, error, usage} of [
      {
        name: 'shows trace flags for extra positional arguments',
        args: ['performance_start_trace', '1', 'false', 'false'],
        error: 'Unknown arguments: false, false',
        usage: 'performance_start_trace <pageId> [--reload] [--autoStop]',
      },
      {
        name: 'shows a missing required positional argument',
        args: ['close_heapsnapshot'],
        error: 'Not enough non-option arguments: got 0, need at least 1',
        usage: 'close_heapsnapshot <filePath>',
      },
      {
        name: 'does not suggest positional arguments as flags',
        args: ['close_heapsnapshot', './snap.heapsnapshot', '--file'],
        error: 'Unknown argument: file',
        usage: 'close_heapsnapshot <filePath>',
      },
      {
        name: 'does not suggest --filePath for the suffix --path',
        args: ['performance_start_trace', '1', '--path'],
        error: 'Unknown argument: path',
        usage: 'performance_start_trace <pageId>',
      },
      {
        name: 'rejects unknown flags after an enum array option',
        args: ['list_console_messages', '1', '--types', 'error', '--weird'],
        error: 'Unknown argument: weird',
        usage: 'list_console_messages <pageId>',
      },
    ]) {
      it(name, async () => {
        const mocks = createCliMocks();

        const exitCode = await runCli(args, mocks.options);

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.isDaemonRunning);
        sinon.assert.notCalled(mocks.sendCommand);
        sinon.assert.calledTwice(mocks.consoleError);
        sinon.assert.calledWithExactly(
          mocks.consoleError.firstCall,
          'Error:',
          error,
        );
        sinon.assert.calledWithExactly(
          mocks.consoleError.secondCall,
          sinon.match(`Usage: chrome-devtools ${usage}`),
        );
      });
    }

    it('suggests matching tool flags after a leading session option', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        [
          '--sessionId',
          SESSION_ID,
          'get_heapsnapshot_details',
          './snap.heapsnapshot',
          '--page',
          '1',
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.isDaemonRunning);
      sinon.assert.notCalled(mocks.sendCommand);
      sinon.assert.calledThrice(mocks.consoleError);
      sinon.assert.calledWithExactly(
        mocks.consoleError.firstCall,
        'Error:',
        'Unknown argument: page',
      );
      sinon.assert.calledWithExactly(
        mocks.consoleError.secondCall,
        sinon
          .match('Usage: chrome-devtools get_heapsnapshot_details <filePath>')
          .and(sinon.match('[--pageIdx] [--pageSize]')),
      );
      sinon.assert.calledWithExactly(
        mocks.consoleError.thirdCall,
        'Matching flags: --pageIdx, --pageSize',
      );
    });

    for (const {input, expected} of [
      {input: 'AutoSt', expected: 'autoStop'},
      {input: 'autostop', expected: 'autoStop'},
      {input: 'filepath', expected: 'filePath'},
    ]) {
      it(`suggests --${expected} for --${input}`, async () => {
        const mocks = createCliMocks();

        const exitCode = await runCli(
          ['performance_start_trace', '1', `--${input}`],
          mocks.options,
        );

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.isDaemonRunning);
        sinon.assert.notCalled(mocks.sendCommand);
        sinon.assert.calledThrice(mocks.consoleError);
        sinon.assert.calledWithExactly(
          mocks.consoleError.firstCall,
          'Error:',
          `Unknown argument: ${input}`,
        );
        sinon.assert.calledWithExactly(
          mocks.consoleError.secondCall,
          sinon.match(
            'Usage: chrome-devtools performance_start_trace <pageId>',
          ),
        );
        sinon.assert.calledWithExactly(
          mocks.consoleError.thirdCall,
          `Matching flags: --${expected}`,
        );
      });
    }
  });

  describe('auto-start on tool commands', () => {
    it('does not forward emulate viewport tool arg to daemon startup flags on auto-start', async () => {
      const mocks = createCliMocks();
      const toolResult: CallToolResult = {
        content: [{type: 'text', text: 'Emulated viewport'}],
      };
      mocks.sendCommand.resolves({
        success: true,
        result: JSON.stringify(toolResult),
        error: null,
      });
      mocks.handleResponse.resolves('Emulated viewport');

      const exitCode = await runCli(
        ['emulate', '1', '--viewport', '500x400x1', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(mocks.isDaemonRunning, SESSION_ID);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli'],
        SESSION_ID,
      );
      sinon.assert.notCalled(mocks.stopDaemon);
      sinon.assert.notCalled(mocks.verifyDaemonVersion);
      sinon.assert.calledOnceWithMatch(mocks.logDisclaimers, {
        viaCli: true,
        viewport: undefined,
      });
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'emulate',
          args: {
            pageId: 1,
            viewport: '500x400x1',
          },
        },
        SESSION_ID,
        180_000,
      );
      sinon.assert.calledOnceWithExactly(
        mocks.handleResponse,
        toolResult,
        'md',
      );
      sinon.assert.calledOnceWithExactly(mocks.consoleLog, 'Emulated viewport');
      sinon.assert.notCalled(mocks.consoleError);
      sinon.assert.notCalled(mocks.consoleWarn);
    });

    it('does not forward a two-part emulate viewport value to daemon startup flags on auto-start', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['emulate', '1', '--viewport', '500x400', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli'],
        SESSION_ID,
      );
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'emulate',
          args: {
            pageId: 1,
            viewport: '500x400',
          },
        },
        SESSION_ID,
        180_000,
      );
    });

    it('does not auto-start the daemon when it is already running', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        ['emulate', '1', '--viewport', '500x400x1', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(mocks.isDaemonRunning, SESSION_ID);
      sinon.assert.notCalled(mocks.startDaemon);
      sinon.assert.notCalled(mocks.stopDaemon);
      sinon.assert.notCalled(mocks.logDisclaimers);
      sinon.assert.calledOnceWithExactly(
        mocks.verifyDaemonVersion,
        SESSION_ID,
        VERSION,
      );
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'emulate',
          args: {
            pageId: 1,
            viewport: '500x400x1',
          },
        },
        SESSION_ID,
        180_000,
      );
    });

    it('forwards space-separated dash-prefixed values for string array options', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        [
          'get_css_styles',
          '1',
          '1_1',
          '--computed-properties',
          '--brandTone',
          'color',
          '-webkit-line-clamp',
          '--page-size',
          '5',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'get_css_styles',
          args: {
            pageId: 1,
            uid: '1_1',
            computedProperties: ['--brandTone', 'color', '-webkit-line-clamp'],
            pageSize: 5,
          },
        },
        SESSION_ID,
        180_000,
      );
    });

    it('forwards dash-prefixed values after a --flag=value string array option', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        [
          'get_css_styles',
          '1',
          '1_1',
          '--computed-properties=--brandTone',
          '--accent',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'get_css_styles',
          args: {
            pageId: 1,
            uid: '1_1',
            computedProperties: ['--brandTone', '--accent'],
          },
        },
        SESSION_ID,
        180_000,
      );
    });

    it('returns exit code 1 when tool invocation fails', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      mocks.sendCommand.resolves({
        success: false,
        result: '',
        error: 'tool failed',
      });

      const exitCode = await runCli(
        ['emulate', '1', '--viewport', '500x400x1', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.handleResponse);
      sinon.assert.calledOnceWithExactly(
        mocks.consoleError,
        'Error:',
        'tool failed',
      );
    });

    it('returns exit code 1 when the tool result has isError=true in md format', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const toolResult: CallToolResult = {
        content: [{type: 'text', text: 'Element not found'}],
        isError: true,
      };
      mocks.sendCommand.resolves({
        success: true,
        result: JSON.stringify(toolResult),
        error: null,
      });
      mocks.handleResponse.resolves('Element not found');

      const exitCode = await runCli(
        ['fill', '1', '1_1', 'value', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(
        mocks.handleResponse,
        toolResult,
        'md',
      );
      sinon.assert.calledOnceWithExactly(mocks.consoleLog, 'Element not found');
    });

    it('returns exit code 1 when the tool result has isError=true in json format', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const toolResult: CallToolResult = {
        content: [{type: 'text', text: 'Element not found'}],
        isError: true,
      };
      mocks.sendCommand.resolves({
        success: true,
        result: JSON.stringify(toolResult),
        error: null,
      });
      mocks.handleResponse.resolves(JSON.stringify(toolResult.content));

      const exitCode = await runCli(
        [
          'fill',
          '1',
          '1_1',
          'value',
          '--output-format=json',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(
        mocks.handleResponse,
        toolResult,
        'json',
      );
      sinon.assert.calledOnceWithExactly(
        mocks.consoleLog,
        JSON.stringify(toolResult.content),
      );
    });

    it('returns exit code 1 when executing a tool command rejects', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const error = new Error('connection reset');
      mocks.sendCommand.rejects(error);

      const exitCode = await runCli(
        ['emulate', '1', '--viewport', '500x400x1', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.handleResponse);
      sinon.assert.calledOnceWithExactly(
        mocks.consoleError,
        'Failed to execute command:',
        error,
      );
    });

    for (const args of [
      ['--rpc-timeout', '5m', 'type_text', '1', '--hello'],
      ['type_text', '1', '--hello', '--rpcTimeout=5m'],
    ]) {
      it(`passes --rpc-timeout to sendCommand but not to the tool for ${args.join(' ')}`, async () => {
        const mocks = createCliMocks();
        mocks.isDaemonRunning.returns(true);

        const exitCode = await runCli(
          ['--sessionId', SESSION_ID, ...args],
          mocks.options,
        );

        assert.strictEqual(exitCode, 0);
        sinon.assert.calledOnceWithExactly(
          mocks.sendCommand,
          {
            method: 'invoke_tool',
            tool: 'type_text',
            args: {pageId: 1, text: '--hello'},
          },
          SESSION_ID,
          300_000,
        );
      });
    }

    it('does not add the --timeout of a tool to the RPC timeout', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        [
          '--sessionId',
          SESSION_ID,
          'new_page',
          'about:blank',
          '--timeout=240000',
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {
          method: 'invoke_tool',
          tool: 'new_page',
          args: {url: 'about:blank', timeout: 240_000},
        },
        SESSION_ID,
        180_000,
      );
    });

    for (const {value, message} of [
      {
        value: '=0s',
        message:
          'Invalid rpc-timeout "0s". Expected a positive integer followed by s, m or h, for example 90s, 30m or 2h.',
      },
      {
        value: '',
        message: 'Not enough arguments following: rpc-timeout',
      },
    ]) {
      it(`rejects --rpc-timeout${value} without calling the tool`, async () => {
        const mocks = createCliMocks();

        const exitCode = await runCli(
          ['--sessionId', SESSION_ID, 'list_pages', `--rpc-timeout${value}`],
          mocks.options,
        );

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.isDaemonRunning);
        sinon.assert.notCalled(mocks.sendCommand);
        sinon.assert.calledOnceWithExactly(
          mocks.consoleError,
          'Error:',
          message,
        );
      });
    }
  });

  describe('start', () => {
    it('forwards explicit startup flags without stopping when daemon is not running', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['start', '--headless=false', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.notCalled(mocks.stopDaemon);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli', '--no-headless'],
        SESSION_ID,
      );
      sinon.assert.calledOnceWithMatch(mocks.logDisclaimers, {
        viaCli: true,
        headless: false,
      });
    });

    it('stops an existing daemon before restarting', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        ['start', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(mocks.stopDaemon, SESSION_ID);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli'],
        SESSION_ID,
      );
      sinon.assert.callOrder(mocks.stopDaemon, mocks.startDaemon);
    });

    it('rejects --viewport on start without starting the daemon', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['start', '--viewport', '1280x720', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.startDaemon);
      sinon.assert.notCalled(mocks.stopDaemon);
      sinon.assert.calledTwice(mocks.consoleError);
      sinon.assert.calledWithExactly(
        mocks.consoleError.firstCall,
        'Error:',
        'Unknown argument: viewport',
      );
    });

    it('returns exit code 1 and logs once when startDaemon rejects', async () => {
      const mocks = createCliMocks();
      const error = new Error('daemon failed to start');
      mocks.startDaemon.rejects(error);

      const exitCode = await runCli(
        ['start', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(mocks.consoleError, error);
      sinon.assert.notCalled(mocks.logDisclaimers);
    });

    it('returns exit code 1 and logs once when start config validation fails', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        [
          'start',
          '--userDataDir',
          '/tmp/profile',
          '--isolated',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.startDaemon);
      sinon.assert.calledOnceWithMatch(
        mocks.consoleError,
        sinon.match.instanceOf(Error),
      );
    });

    for (const argv of [
      ['start', '--workspace', '--sessionId', SESSION_ID],
      ['start', '--workspace', '--headless', '--sessionId', SESSION_ID],
      ['start', '--filesystem-root', '--sessionId', SESSION_ID],
      ['start', '--workspace=', '--sessionId', SESSION_ID],
    ]) {
      it(`rejects ${argv.slice(0, -2).join(' ')} without starting or stopping the daemon`, async () => {
        const mocks = createCliMocks();
        mocks.isDaemonRunning.returns(true);

        const exitCode = await runCli(argv, mocks.options);

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.startDaemon);
        sinon.assert.notCalled(mocks.stopDaemon);
      });
    }

    for (const value of ['', '   ']) {
      it(`rejects --workspace ${JSON.stringify(value)} without starting or stopping the daemon`, async () => {
        const mocks = createCliMocks();
        mocks.isDaemonRunning.returns(true);

        const exitCode = await runCli(
          ['start', '--workspace', value, '--sessionId', SESSION_ID],
          mocks.options,
        );

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.startDaemon);
        sinon.assert.notCalled(mocks.stopDaemon);
        sinon.assert.calledOnceWithExactly(
          mocks.consoleError,
          'Error:',
          'Invalid --filesystemRoot: at least one non-empty path is required.',
        );
      });
    }

    it('forwards non-empty --workspace paths on start', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['start', '--workspace', '/tmp/project', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli', '--filesystem-root=/tmp/project'],
        SESSION_ID,
      );
    });

    it('preserves security flags when a start option value matches a tool name', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        [
          'start',
          '--workspace',
          'click',
          '--no-javascript-evaluation',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli', '--no-javascript-evaluation', '--filesystem-root=click'],
        SESSION_ID,
      );
    });

    it('preserves security flags when start options precede the start command', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        [
          '--workspace',
          'click',
          '--no-javascript-evaluation',
          'start',
          '--sessionId',
          SESSION_ID,
        ],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.startDaemon,
        ['--viaCli', '--no-javascript-evaluation', '--filesystem-root=click'],
        SESSION_ID,
      );
    });

    it('rejects prototype property names as unknown commands without crashing', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['constructor', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.startDaemon);
      sinon.assert.notCalled(mocks.sendCommand);
      sinon.assert.calledTwice(mocks.consoleError);
      sinon.assert.calledWithExactly(
        mocks.consoleError.firstCall,
        'Error:',
        'Unknown argument: constructor',
      );
      sinon.assert.calledWithExactly(
        mocks.consoleError.secondCall,
        sinon.match("Run 'chrome-devtools --help'"),
      );
    });
  });

  describe('status', () => {
    it('prints daemon startup args when running', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const statusResult: DaemonStatusResult = {
        pid: 4242,
        socketPath: '/tmp/server.sock',
        startDate: '2026-01-01T00:00:00.000Z',
        version: VERSION,
        args: ['--viaCli'],
      };
      mocks.sendCommand.resolves({
        success: true,
        result: JSON.stringify(statusResult),
        error: null,
      });

      const exitCode = await runCli(
        ['status', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(
        mocks.sendCommand,
        {method: 'status'},
        SESSION_ID,
      );
      sinon.assert.calledWithExactly(
        mocks.consoleLog.firstCall,
        'chrome-devtools-mcp daemon is running.',
      );
      sinon.assert.calledWithExactly(
        mocks.consoleLog.secondCall,
        `pid=4242 socket=/tmp/server.sock start-date=2026-01-01T00:00:00.000Z version=${VERSION}`,
      );
      sinon.assert.calledWithExactly(
        mocks.consoleLog.thirdCall,
        'args=["--viaCli"]',
      );
      sinon.assert.notCalled(mocks.consoleWarn);
    });

    it('redacts sensitive daemon startup args when printing status', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const statusResult: DaemonStatusResult = {
        pid: 4242,
        socketPath: '/tmp/server.sock',
        startDate: '2026-01-01T00:00:00.000Z',
        version: VERSION,
        args: [
          '--viaCli',
          '--ws-endpoint=wss://user:pass@127.0.0.1:9222/ws?token=SECRET',
          '--ws-headers={"Authorization":"Bearer HEADER_SECRET"}',
          '--browser-url=http://admin:pw@127.0.0.1:9222/?key=API_KEY',
        ],
      };
      mocks.sendCommand.resolves({
        success: true,
        result: JSON.stringify(statusResult),
        error: null,
      });

      const exitCode = await runCli(
        ['status', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledWithExactly(
        mocks.consoleLog.thirdCall,
        'args=["--viaCli","--ws-endpoint=wss://127.0.0.1:9222/ws?REDACTED","--ws-headers=[REDACTED]","--browser-url=http://127.0.0.1:9222/?REDACTED"]',
      );
    });

    it('reports when daemon is not running without querying it', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['status', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.notCalled(mocks.sendCommand);
      sinon.assert.calledOnceWithExactly(
        mocks.consoleLog,
        'chrome-devtools-mcp daemon is not running.',
      );
    });

    it('returns exit code 1 and logs once when status query rejects', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const error = new Error('socket unreachable');
      mocks.sendCommand.rejects(error);

      const exitCode = await runCli(
        ['status', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(mocks.consoleError, error);
    });

    it('returns exit code 1 when status returns an error response', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      mocks.sendCommand.resolves({
        success: false,
        result: '',
        error: 'status failed',
      });

      const exitCode = await runCli(
        ['status', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(
        mocks.consoleError,
        'Error:',
        'status failed',
      );
    });
  });

  describe('stop', () => {
    it('stops a running daemon', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);

      const exitCode = await runCli(
        ['stop', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.calledOnceWithExactly(mocks.stopDaemon, SESSION_ID);
    });

    it('does nothing when the daemon is not running', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['stop', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 0);
      sinon.assert.notCalled(mocks.stopDaemon);
    });

    it('returns exit code 1 and logs once when stopDaemon rejects', async () => {
      const mocks = createCliMocks();
      mocks.isDaemonRunning.returns(true);
      const error = new Error('failed to stop');
      mocks.stopDaemon.rejects(error);

      const exitCode = await runCli(
        ['stop', '--sessionId', SESSION_ID],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.calledOnceWithExactly(mocks.consoleError, error);
    });
  });

  describe('sessionId', () => {
    const FLAG_SESSION_ID = '11111111-2222-3333-4444-555555555555';
    const ENV_SESSION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const LEGACY_SESSION_ID = 'deadbeef-cafe-babe-0123-456789abcdef';

    it('lists --sessionId and $CHROME_DEVTOOLS_SESSION_ID in --help', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(['--help'], mocks.options);

      assert.strictEqual(exitCode, 0);
      sinon.assert.notCalled(mocks.isDaemonRunning);
      sinon.assert.notCalled(mocks.startDaemon);
      sinon.assert.calledOnceWithMatch(
        mocks.consoleLog,
        sinon
          .match('--sessionId')
          .and(sinon.match('[default: $CHROME_DEVTOOLS_SESSION_ID]')),
      );
    });

    const invalidCases: Array<{
      name: string;
      args: string[];
      env: NodeJS.ProcessEnv;
    }> = [
      {
        name: '--sessionId',
        args: ['status', '--sessionId', 'not_a_session_id'],
        env: {},
      },
      {
        name: 'CHROME_DEVTOOLS_SESSION_ID',
        args: ['status'],
        env: {CHROME_DEVTOOLS_SESSION_ID: 'not_a_session_id'},
      },
      {
        name: 'CD4A_INTERNAL_DAEMON_SESSION_ID',
        args: ['status'],
        env: {CD4A_INTERNAL_DAEMON_SESSION_ID: 'not_a_session_id'},
      },
    ];

    for (const invalidCase of invalidCases) {
      it(`rejects an invalid ${invalidCase.name} without invoking daemon commands`, async () => {
        const mocks = createCliMocks();

        const exitCode = await runCli(invalidCase.args, {
          ...mocks.options,
          env: invalidCase.env,
        });

        assert.strictEqual(exitCode, 1);
        sinon.assert.notCalled(mocks.isDaemonRunning);
        sinon.assert.notCalled(mocks.startDaemon);
        sinon.assert.notCalled(mocks.stopDaemon);
        sinon.assert.notCalled(mocks.sendCommand);
        sinon.assert.calledOnceWithExactly(
          mocks.consoleError,
          'Error:',
          'Invalid sessionId: not_a_session_id',
        );
      });
    }

    const precedenceCases: Array<{
      name: string;
      extraArgs: string[];
      env: NodeJS.ProcessEnv;
      expectedSessionId: string;
    }> = [
      {
        name: 'defaults to empty session ID when neither flag nor env is set',
        extraArgs: [],
        env: {},
        expectedSessionId: '',
      },
      {
        name: 'uses CD4A_INTERNAL_DAEMON_SESSION_ID when set alone',
        extraArgs: [],
        env: {CD4A_INTERNAL_DAEMON_SESSION_ID: LEGACY_SESSION_ID},
        expectedSessionId: LEGACY_SESSION_ID,
      },
      {
        name: 'falls back to CD4A_INTERNAL_DAEMON_SESSION_ID when CHROME_DEVTOOLS_SESSION_ID is empty',
        extraArgs: [],
        env: {
          CHROME_DEVTOOLS_SESSION_ID: '',
          CD4A_INTERNAL_DAEMON_SESSION_ID: LEGACY_SESSION_ID,
        },
        expectedSessionId: LEGACY_SESSION_ID,
      },
      {
        name: 'prefers CHROME_DEVTOOLS_SESSION_ID over CD4A_INTERNAL_DAEMON_SESSION_ID',
        extraArgs: [],
        env: {
          CHROME_DEVTOOLS_SESSION_ID: ENV_SESSION_ID,
          CD4A_INTERNAL_DAEMON_SESSION_ID: LEGACY_SESSION_ID,
        },
        expectedSessionId: ENV_SESSION_ID,
      },
      {
        name: 'prefers --sessionId over CHROME_DEVTOOLS_SESSION_ID and CD4A_INTERNAL_DAEMON_SESSION_ID',
        extraArgs: ['--sessionId', FLAG_SESSION_ID],
        env: {
          CHROME_DEVTOOLS_SESSION_ID: ENV_SESSION_ID,
          CD4A_INTERNAL_DAEMON_SESSION_ID: LEGACY_SESSION_ID,
        },
        expectedSessionId: FLAG_SESSION_ID,
      },
    ];

    for (const testCase of precedenceCases) {
      describe(testCase.name, () => {
        it('scopes start to the resolved session ID', async () => {
          const mocks = createCliMocks();
          mocks.isDaemonRunning.returns(true);

          const exitCode = await runCli(['start', ...testCase.extraArgs], {
            ...mocks.options,
            env: testCase.env,
          });

          assert.strictEqual(exitCode, 0);
          sinon.assert.calledOnceWithExactly(
            mocks.isDaemonRunning,
            testCase.expectedSessionId,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.stopDaemon,
            testCase.expectedSessionId,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.startDaemon,
            ['--viaCli'],
            testCase.expectedSessionId,
          );
        });

        it('scopes status to the resolved session ID', async () => {
          const mocks = createCliMocks();
          mocks.isDaemonRunning.returns(true);
          const statusResult: DaemonStatusResult = {
            pid: 4242,
            socketPath: '/tmp/server.sock',
            startDate: '2026-01-01T00:00:00.000Z',
            version: VERSION,
            args: ['--viaCli'],
          };
          mocks.sendCommand.resolves({
            success: true,
            result: JSON.stringify(statusResult),
            error: null,
          });

          const exitCode = await runCli(['status', ...testCase.extraArgs], {
            ...mocks.options,
            env: testCase.env,
          });

          assert.strictEqual(exitCode, 0);
          sinon.assert.calledOnceWithExactly(
            mocks.isDaemonRunning,
            testCase.expectedSessionId,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.sendCommand,
            {method: 'status'},
            testCase.expectedSessionId,
          );
        });

        it('scopes stop to the resolved session ID', async () => {
          const mocks = createCliMocks();
          mocks.isDaemonRunning.returns(true);

          const exitCode = await runCli(['stop', ...testCase.extraArgs], {
            ...mocks.options,
            env: testCase.env,
          });

          assert.strictEqual(exitCode, 0);
          sinon.assert.calledOnceWithExactly(
            mocks.isDaemonRunning,
            testCase.expectedSessionId,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.stopDaemon,
            testCase.expectedSessionId,
          );
        });

        it('scopes tool auto-start and invocation to the resolved session ID', async () => {
          const mocks = createCliMocks();

          const exitCode = await runCli(['list_pages', ...testCase.extraArgs], {
            ...mocks.options,
            env: testCase.env,
          });

          assert.strictEqual(exitCode, 0);
          sinon.assert.calledOnceWithExactly(
            mocks.isDaemonRunning,
            testCase.expectedSessionId,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.startDaemon,
            ['--viaCli'],
            testCase.expectedSessionId,
          );
          sinon.assert.notCalled(mocks.verifyDaemonVersion);
          sinon.assert.calledOnceWithExactly(
            mocks.sendCommand,
            {method: 'invoke_tool', tool: 'list_pages', args: {}},
            testCase.expectedSessionId,
            180_000,
          );
        });

        it('scopes tool invocation on a running daemon to the resolved session ID', async () => {
          const mocks = createCliMocks();
          mocks.isDaemonRunning.returns(true);

          const exitCode = await runCli(['list_pages', ...testCase.extraArgs], {
            ...mocks.options,
            env: testCase.env,
          });

          assert.strictEqual(exitCode, 0);
          sinon.assert.calledOnceWithExactly(
            mocks.isDaemonRunning,
            testCase.expectedSessionId,
          );
          sinon.assert.notCalled(mocks.startDaemon);
          sinon.assert.calledOnceWithExactly(
            mocks.verifyDaemonVersion,
            testCase.expectedSessionId,
            VERSION,
          );
          sinon.assert.calledOnceWithExactly(
            mocks.sendCommand,
            {method: 'invoke_tool', tool: 'list_pages', args: {}},
            testCase.expectedSessionId,
            180_000,
          );
        });
      });
    }
  });

  describe('wait_for', () => {
    for (const {name, argv, expectedArgs} of [
      {
        name: 'forwards a single text positional',
        argv: ['wait_for', '1', 'Hello'],
        expectedArgs: {pageId: 1, text: ['Hello']},
      },
      {
        name: 'forwards multiple texts with --timeout and --visible',
        argv: [
          'wait_for',
          '1',
          'Loaded',
          'Ready',
          '--timeout',
          '5000',
          '--visible',
        ],
        expectedArgs: {
          pageId: 1,
          text: ['Loaded', 'Ready'],
          timeout: 5000,
          visible: true,
        },
      },
      {
        name: 'forwards flags placed before positional text',
        argv: ['wait_for', '1', '--visible=true', '--timeout=5000', 'Loaded'],
        expectedArgs: {
          pageId: 1,
          text: ['Loaded'],
          timeout: 5000,
          visible: true,
        },
      },
      {
        name: 'keeps numeric-looking text values as strings',
        argv: ['wait_for', '1', '404', '-5', '0'],
        expectedArgs: {pageId: 1, text: ['404', '-5', '0']},
      },
      {
        name: 'forwards literal flag-like text values after --',
        argv: ['wait_for', '1', '--', '--visible', '-item'],
        expectedArgs: {pageId: 1, text: ['--visible', '-item']},
      },
    ]) {
      it(name, async () => {
        const mocks = createCliMocks();
        mocks.isDaemonRunning.returns(true);

        const exitCode = await runCli(
          ['--sessionId', SESSION_ID, ...argv],
          mocks.options,
        );

        assert.strictEqual(exitCode, 0);
        sinon.assert.calledOnceWithExactly(
          mocks.sendCommand,
          {
            method: 'invoke_tool',
            tool: 'wait_for',
            args: expectedArgs,
          },
          SESSION_ID,
          180_000,
        );
      });
    }

    it('rejects wait_for without any text argument', async () => {
      const mocks = createCliMocks();

      const exitCode = await runCli(
        ['--sessionId', SESSION_ID, 'wait_for', '1'],
        mocks.options,
      );

      assert.strictEqual(exitCode, 1);
      sinon.assert.notCalled(mocks.isDaemonRunning);
      sinon.assert.notCalled(mocks.sendCommand);
      sinon.assert.calledTwice(mocks.consoleError);
      sinon.assert.calledWithExactly(
        mocks.consoleError.firstCall,
        'Error:',
        'Not enough non-option arguments: got 1, need at least 2',
      );
      sinon.assert.calledWithExactly(
        mocks.consoleError.secondCall,
        'Usage: chrome-devtools wait_for <pageId> <text..> [--timeout] [--visible] [--disappear] [--includeSnapshot]',
      );
    });
  });
});
