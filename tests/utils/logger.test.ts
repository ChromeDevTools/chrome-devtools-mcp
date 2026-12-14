// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import {afterEach, describe, it, mock} from 'node:test';
import util from 'node:util';
import sinon from 'sinon';

import {
  escapeForLog,
  flushLogs,
  logger,
  redactConnectOptionsForLogging,
  redactDaemonArgsForLogging,
  redactUrlForLogging,
  puppeteerLogger,
  saveLogsToFile,
  stripTerminalEscapes,
} from '../../src/utils/logger.js';

describe('puppeteerLogger', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('should return undefined if debuglog is not enabled and no log file', () => {
    mock.method(util, 'debuglog', () => {
      return Object.assign(() => undefined, {enabled: false});
    });

    const logger = puppeteerLogger('test-prefix');
    assert.strictEqual(logger, undefined);
  });

  it('should return a logger function if debuglog is enabled and no log file', () => {
    const dbgMock = Object.assign(mock.fn(), {enabled: true});
    mock.method(util, 'debuglog', () => dbgMock);

    const logger = puppeteerLogger('test-prefix');
    assert.ok(logger);
    assert.strictEqual(typeof logger, 'function');

    logger('hello %s', 'world');

    assert.strictEqual(dbgMock.mock.calls.length, 1);
    assert.strictEqual(dbgMock.mock.calls[0].arguments[0], '%s %s');
    const dateArg = dbgMock.mock.calls[0].arguments[1] as string;
    assert.match(dateArg, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.strictEqual(dbgMock.mock.calls[0].arguments[2], 'hello world');
  });

  it('should return a logger function that writes to file if log file is active', () => {
    const writeMock = mock.fn();
    const mockStream = {
      write: writeMock,
      on: mock.fn(),
    } as unknown as fs.WriteStream;

    mock.method(fs, 'createWriteStream', () => mockStream);
    const dbgMock = Object.assign(mock.fn(), {enabled: true});
    mock.method(util, 'debuglog', () => dbgMock);

    saveLogsToFile('dummy.log');

    const logger = puppeteerLogger('test-prefix');
    assert.ok(logger);
    assert.strictEqual(typeof logger, 'function');

    logger('hello %s', 'world');

    assert.strictEqual(writeMock.mock.calls.length, 1);
    const writeArg = writeMock.mock.calls[0].arguments[0] as string;
    assert.match(writeArg, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
    assert.ok(writeArg.includes('test-prefix'));
    assert.ok(writeArg.includes('hello world\n'));
  });
});

describe('flushLogs', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('detaches the log stream after flush', async () => {
    const mockStream = sinon.createStubInstance(fs.WriteStream);
    mockStream.end.callsArg(0);
    mock.method(fs, 'createWriteStream', () => mockStream);

    const logFile = saveLogsToFile('dummy.log');
    assert.ok(logger);
    logger('before flush');
    await flushLogs(logFile);
    logger('after flush');

    sinon.assert.calledOnce(mockStream.write);
    sinon.assert.calledOnce(mockStream.end);
  });
});

describe('escapeForLog', () => {
  it('returns a JSON string literal', () => {
    assert.strictEqual(escapeForLog('a"b\\c'), '"a\\"b\\\\c"');
  });

  it('escapes characters that break a log line or control a terminal', () => {
    const cases: Array<[string, string]> = [
      ['\n', '\\n'],
      ['\r', '\\r'],
      ['\u001b', '\\u001b'],
      ['\u007f', '\\u007f'],
      ['\u0085', '\\u0085'],
      ['\u009b', '\\u009b'],
      ['\u2028', '\\u2028'],
      ['\u2029', '\\u2029'],
    ];
    for (const [char, escaped] of cases) {
      assert.strictEqual(escapeForLog(`a${char}b`), `"a${escaped}b"`);
      assert.strictEqual(JSON.parse(escapeForLog(`a${char}b`)), `a${char}b`);
    }
  });
});

describe('stripTerminalEscapes', () => {
  it('strips the OSC title-overwrite and SGR sequences from PoC bytes', () => {
    const poc = '\x1b]0;PWned-TITLE\x07\x1b[31mESCAPE-INJECTION\x1b[0m';
    assert.strictEqual(stripTerminalEscapes(poc), 'ESCAPE-INJECTION');
  });

  it('removes OSC sequences entirely, payloads included, BEL and ST', () => {
    assert.strictEqual(stripTerminalEscapes('\x1b]8;;http://e.test\x07x'), 'x');
    assert.strictEqual(stripTerminalEscapes('\x1b]52;c;ZWxpemE\x1b\\x'), 'x');
  });

  it('strips CSI sequences of every parameter and final-byte shape', () => {
    assert.strictEqual(stripTerminalEscapes('\x1b[?25lx'), 'x');
    assert.strictEqual(stripTerminalEscapes('\x1b[38;2;1;2;3mx'), 'x');
    assert.strictEqual(stripTerminalEscapes('\x1b[31mx'), 'x');
  });

  it('strips 8-bit C1 introducers before UTF-8 encoding', () => {
    assert.strictEqual(stripTerminalEscapes('31mx'), '31mx');
    assert.strictEqual(stripTerminalEscapes('0;title\x07x'), '0;titlex');
  });

  it('keeps newlines and printable text untouched', () => {
    assert.strictEqual(stripTerminalEscapes('a\nb c'), 'a\nb c');
    assert.strictEqual(stripTerminalEscapes('msg1\nmsg2\n'), 'msg1\nmsg2\n');
  });

  it('strips DCS, APC and PM introducers, leaving payload text inert', () => {
    assert.strictEqual(
      stripTerminalEscapes('\x1bP$qpayload\x1b\\x'),
      'P$qpayload\\x',
    );
    assert.strictEqual(
      stripTerminalEscapes('\x1b_apayload\x07x'),
      '_apayloadx',
    );
    assert.strictEqual(stripTerminalEscapes('\x1b^payload\x07x'), '^payloadx');
  });

  it('cannot swallow text beyond the unterminated OSC line', () => {
    const evil = '\x1b]0;x\nlegit-text\x07\x1b[31mreal';
    assert.strictEqual(stripTerminalEscapes(evil), ']0;x\nlegit-textreal');
  });

  it('is idempotent on already-stripped output', () => {
    const once = stripTerminalEscapes('\x1b]0;PWned\x07\x1b[31mx\x1b[0m');
    assert.strictEqual(stripTerminalEscapes(once), once);
  });
});

describe('sensitive connection logging', () => {
  it('removes URL userinfo and query parameters, failing closed on invalid URLs', () => {
    assert.strictEqual(
      redactUrlForLogging('wss://user:pass@example.test/browser?token=SECRET'),
      'wss://example.test/browser?REDACTED',
    );
    assert.strictEqual(
      redactUrlForLogging('http://example.test/json/version?key=SECRET'),
      'http://example.test/json/version?REDACTED',
    );
    assert.strictEqual(redactUrlForLogging('not a URL:SECRET'), '[REDACTED]');
  });

  it('redacts URLs and headers without changing the connection options', () => {
    const options = {
      browserWSEndpoint: 'wss://admin:password@example.test/ws?key=URL_SECRET',
      browserURL: 'http://example.test/json?token=OTHER_SECRET',
      headers: {
        Authorization: 'Bearer HEADER_SECRET',
        'X-Token': 'ALSO_SECRET',
      },
    };
    const sanitized = redactConnectOptionsForLogging(options);
    assert.deepStrictEqual(sanitized.headers, {
      Authorization: '[REDACTED]',
      'X-Token': '[REDACTED]',
    });
    for (const secret of [
      'password',
      'URL_SECRET',
      'OTHER_SECRET',
      'HEADER_SECRET',
      'ALSO_SECRET',
    ]) {
      assert.ok(!JSON.stringify(sanitized).includes(secret));
    }
    assert.strictEqual(options.headers.Authorization, 'Bearer HEADER_SECRET');
    assert.match(options.browserWSEndpoint, /URL_SECRET/);
  });

  it('redacts wsOptions.headers while preserving sibling wsOptions', () => {
    const options = {
      browserWSEndpoint: 'wss://user:password@example.test/ws?token=URL_SECRET',
      wsOptions: {
        keepAlive: true,
        headers: {
          Authorization: 'Bearer HEADER_SECRET',
          'X-Api-Key': 'API_SECRET',
        },
      },
    };
    const sanitized = redactConnectOptionsForLogging(options);
    assert.deepStrictEqual(sanitized.wsOptions, {
      keepAlive: true,
      headers: {
        Authorization: '[REDACTED]',
        'X-Api-Key': '[REDACTED]',
      },
    });
    for (const secret of [
      'password',
      'URL_SECRET',
      'HEADER_SECRET',
      'API_SECRET',
    ]) {
      assert.ok(!JSON.stringify(sanitized).includes(secret));
    }
    assert.strictEqual(
      options.wsOptions.headers.Authorization,
      'Bearer HEADER_SECRET',
    );
  });

  it('keeps wsOptions unchanged when wsOptions.headers is undefined', () => {
    const options = {
      browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test',
      wsOptions: {
        keepAlive: true,
        headers: undefined,
      },
    };
    const sanitized = redactConnectOptionsForLogging(options);
    assert.deepStrictEqual(sanitized.wsOptions, {
      keepAlive: true,
      headers: undefined,
    });
  });

  it('redacts daemon startup flags without modifying the arguments passed to spawn', () => {
    const args = [
      '--wsHeaders',
      '{"Authorization":"Bearer HEADER_SECRET"}',
      '--wsEndpoint=wss://user:password@example.test/ws?token=URL_SECRET',
      '--browserUrl',
      'http://example.test?key=OTHER_SECRET',
      '--logFile',
      '/tmp/example.log',
      '--ws-headers={"X-Api-Key":"DASH_SECRET"}',
    ];
    const sanitized = redactDaemonArgsForLogging(args);
    assert.deepStrictEqual(sanitized, [
      '--wsHeaders',
      '[REDACTED]',
      '--wsEndpoint=wss://example.test/ws?REDACTED',
      '--browserUrl',
      'http://example.test/?REDACTED',
      '--logFile',
      '/tmp/example.log',
      '--ws-headers=[REDACTED]',
    ]);
    assert.match(args[1], /HEADER_SECRET/);
    assert.ok(!JSON.stringify(sanitized).includes('SECRET'));
    assert.ok(!JSON.stringify(sanitized).includes('password'));
  });
});
