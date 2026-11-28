/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs, {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {dirname} from 'node:path';
import {describe, it, afterEach, beforeEach} from 'node:test';

import sinon from 'sinon';

import {
  DEFAULT_RPC_TIMEOUT_MS,
  sendCommand,
  handleResponse,
  startDaemon,
  stopDaemon,
  verifyDaemonVersion,
} from '../../src/daemon/client.js';
import type {DaemonStatusResult} from '../../src/daemon/types.js';
import {MAX_SET_TIMEOUT_MS} from '../../src/utils/duration.js';
import {
  DAEMON_SCRIPT_PATH,
  IS_WINDOWS,
  getDaemonPid,
  getPidFilePath,
  getSocketPath,
  isDaemonRunning,
} from '../../src/daemon/utils.js';
import {VERSION} from '../../src/version.js';
import {createTempDir, spawnReadyProcess} from '../utils.js';

describe('stopDaemon signal failures', () => {
  it('rejects and keeps the PID file when SIGKILL throws EPERM', async () => {
    using dir = createTempDir('cdm-stop-denied-');
    const {sessionId, pid, clock, kill, unlink} = setupStopDaemonSignalFailure(
      dir.path,
    );

    const stopped = assert.rejects(stopDaemon(sessionId), {
      message: `Failed to stop daemon (pid ${pid}): kill EPERM`,
    });
    await Promise.all([clock.tickAsync(10_000), stopped]);

    sinon.assert.calledWithExactly(kill, pid, 'SIGKILL');
    sinon.assert.notCalled(unlink);
    assert.strictEqual(getDaemonPid(sessionId), pid);
  });

  it('ignores SIGKILL ESRCH in the error handler and removes the PID file', async () => {
    using dir = createTempDir('cdm-stop-exited-');
    const {sessionId, pid, pidFilePath, clock, kill, unlink} =
      setupStopDaemonSignalFailure(dir.path);
    kill
      .withArgs(pid, 'SIGKILL')
      .throws(Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'}));

    const stopped = assert.doesNotReject(stopDaemon(sessionId));
    await Promise.all([clock.tickAsync(10_000), stopped]);

    sinon.assert.calledWithExactly(kill, pid, 'SIGKILL');
    sinon.assert.calledOnceWithExactly(unlink, pidFilePath);
    assert.strictEqual(getDaemonPid(sessionId), null);
  });
});

function setupStopDaemonSignalFailure(runtimeDir: string) {
  sinon
    .stub(process, 'env')
    .value({...process.env, XDG_RUNTIME_DIR: runtimeDir});
  const sessionId = crypto.randomUUID();
  const pid = 1234567895;
  const pidFilePath = getPidFilePath(sessionId);
  mkdirSync(dirname(pidFilePath), {recursive: true, mode: 0o700});
  writeFileSync(pidFilePath, String(pid), {mode: 0o600});
  const clock = sinon.useFakeTimers({toFake: ['Date', 'setTimeout']});
  sinon.stub(fs, 'existsSync').callThrough().withArgs('/proc').returns(false);
  sinon.stub(childProcess, 'execFileSync').returns(DAEMON_SCRIPT_PATH);
  sinon.stub(net, 'createConnection').throws(new Error('socket unreachable'));
  const denied = Object.assign(new Error('kill EPERM'), {code: 'EPERM'});
  const kill = sinon.stub(process, 'kill').throws(denied);
  const unlink = sinon.spy(fs, 'unlinkSync');
  return {sessionId, pid, pidFilePath, clock, kill, unlink};
}

describe('daemon client', () => {
  let sessionId: string;

  beforeEach(async () => {
    sessionId = crypto.randomUUID();
    await stopDaemon(sessionId);
  });

  afterEach(async () => {
    await stopDaemon(sessionId);
  });

  describe('start/stop', () => {
    it('should start and stop daemon', async () => {
      assert.ok(
        !isDaemonRunning(sessionId),
        'Daemon should not be running initially',
      );

      await startDaemon([], sessionId);
      assert.ok(
        isDaemonRunning(sessionId),
        'Daemon should be running after start',
      );

      await stopDaemon(sessionId);
      assert.ok(
        !isDaemonRunning(sessionId),
        'Daemon should not be running after stop',
      );
    });

    it('should handle starting daemon when already running', async () => {
      await startDaemon([], sessionId);
      assert.ok(isDaemonRunning(sessionId), 'Daemon should be running');

      // Starting again should be a no-op
      await startDaemon([], sessionId);
      assert.ok(isDaemonRunning(sessionId), 'Daemon should still be running');
    });

    it('should handle stopping daemon when not running', async () => {
      assert.ok(
        !isDaemonRunning(sessionId),
        'Daemon should not be running initially',
      );

      // Stopping when not running should be a no-op
      await stopDaemon(sessionId);
      assert.ok(
        !isDaemonRunning(sessionId),
        'Daemon should still not be running',
      );
    });

    it('should stop and allow restarting a daemon when its socket is unreachable', async () => {
      using child = await spawnReadyProcess([DAEMON_SCRIPT_PATH]);

      const pidFilePath = getPidFilePath(sessionId);
      mkdirSync(dirname(pidFilePath), {recursive: true, mode: 0o700});
      writeFileSync(pidFilePath, String(child.pid), {
        encoding: 'utf-8',
        mode: 0o600,
      });
      assert.ok(
        isDaemonRunning(sessionId),
        'Daemon should be detected as running via PID file',
      );

      await stopDaemon(sessionId);
      assert.ok(
        !isDaemonRunning(sessionId),
        'Unreachable daemon should be stopped via signal fallback',
      );

      await startDaemon([], sessionId);
      assert.ok(
        isDaemonRunning(sessionId),
        'New daemon should start after stopping unreachable daemon',
      );
      assert.notStrictEqual(getDaemonPid(sessionId), child.pid);
    });

    it('should not signal an unrelated process when its PID is in the PID file', async () => {
      using child = await spawnReadyProcess();

      const pidFilePath = getPidFilePath(sessionId);
      mkdirSync(dirname(pidFilePath), {recursive: true, mode: 0o700});
      writeFileSync(pidFilePath, String(child.pid), {
        encoding: 'utf-8',
        mode: 0o600,
      });

      await stopDaemon(sessionId);
      assert.doesNotThrow(
        () => process.kill(child.pid, 0),
        'stopDaemon must not kill the unrelated process',
      );

      await startDaemon([], sessionId);
      assert.ok(
        isDaemonRunning(sessionId),
        'New daemon should start when PID file points to an unrelated process',
      );
      assert.notStrictEqual(getDaemonPid(sessionId), child.pid);
      assert.doesNotThrow(
        () => process.kill(child.pid, 0),
        'startDaemon must not kill the unrelated process',
      );
    });
    it('cancels an in-flight tool call when the client times out and keeps the daemon healthy', async () => {
      await startDaemon([], sessionId);

      await assert.rejects(
        sendCommand(
          {method: 'invoke_tool', tool: 'list_pages', args: {}},
          sessionId,
          50,
        ),
        /Timeout waiting for daemon response/,
      );

      const status = await sendCommand({method: 'status'}, sessionId);
      assert.strictEqual(status.success, true);
    });
  });

  describe('verifyDaemonVersion', () => {
    it('warns when daemon version does not match CLI version', async () => {
      await startDaemon([], sessionId);
      const warning = await verifyDaemonVersion(sessionId, '0.0.0-mismatch');
      assert.ok(
        warning &&
          warning.includes('does not match CLI version (0.0.0-mismatch)'),
        `Expected warning message about version mismatch, got: ${warning}`,
      );
    });

    it('does not warn when daemon version matches CLI version', async () => {
      await startDaemon([], sessionId);
      const warning = await verifyDaemonVersion(sessionId, VERSION);
      assert.strictEqual(
        warning,
        undefined,
        'Should not return warning when version matches',
      );
    });

    it('does nothing when daemon is not running', async () => {
      const warning = await verifyDaemonVersion(sessionId, '0.0.0-mismatch');
      assert.strictEqual(
        warning,
        undefined,
        'Should not return warning when daemon is stopped',
      );
    });
  });

  describe('status', () => {
    it('redacts sensitive startup args in daemon status responses', async () => {
      await startDaemon(
        [
          '--viaCli',
          '--ws-endpoint=wss://user:pass@127.0.0.1:9222/ws?token=SECRET',
          '--ws-headers={"Authorization":"Bearer HEADER_SECRET"}',
        ],
        sessionId,
      );
      const response = await sendCommand({method: 'status'}, sessionId);
      assert.strictEqual(response.success, true);
      const status: DaemonStatusResult = JSON.parse(response.result);
      assert.deepStrictEqual(status.args, [
        '--viaCli',
        '--ws-endpoint=wss://127.0.0.1:9222/ws?REDACTED',
        '--ws-headers=[REDACTED]',
      ]);
    });
  });

  describe('parsing', () => {
    it('handles MCP response with text format', async () => {
      const textResponse = {content: [{type: 'text' as const, text: 'test'}]};
      assert.strictEqual(await handleResponse(textResponse, 'md'), 'test');
    });

    it('handles JSON response', async () => {
      const jsonResponse = {
        content: [],
        structuredContent: {
          test: 'data',
          number: 123,
        },
      };
      assert.strictEqual(
        await handleResponse(jsonResponse, 'json'),
        JSON.stringify(jsonResponse.structuredContent),
      );
    });

    it('handles error response when isError is true with md format', async () => {
      const errorResponse = {
        isError: true,
        content: [{type: 'text' as const, text: 'Something went wrong'}],
      };
      assert.strictEqual(
        await handleResponse(errorResponse, 'md'),
        'Something went wrong',
      );
    });

    it('handles JSON response for performance_analyze_insight with traceInsight', async () => {
      const insightResponse = {
        structuredContent: {
          traceInsight: '## Insight Title: LCP breakdown',
        },
        content: [
          {
            type: 'text' as const,
            text: '## Insight Title: LCP breakdown',
          },
        ],
      };
      assert.strictEqual(
        await handleResponse(insightResponse, 'json'),
        JSON.stringify(insightResponse.structuredContent),
      );
    });

    it('handles error response when isError is true with json format', async () => {
      const errorResponse = {
        isError: true,
        content: [{type: 'text' as const, text: 'Something went wrong'}],
      };
      assert.strictEqual(
        await handleResponse(errorResponse, 'json'),
        JSON.stringify(errorResponse.content),
      );
    });

    it('handles text response when json format is requested but no structured content', async () => {
      const textResponse = {
        content: [{type: 'text' as const, text: 'Fall through text'}],
      };
      assert.deepStrictEqual(
        await handleResponse(textResponse, 'json'),
        JSON.stringify(['Fall through text']),
      );
    });

    it('supports images', async () => {
      const unsupportedContentResponse = {
        content: [
          {
            type: 'image' as const,
            data: 'base64data',
            mimeType: 'image/png',
          },
        ],
        structuredContent: {},
      };
      const response = await handleResponse(unsupportedContentResponse, 'md');
      assert.ok(response.includes('.png'));
    });

    it('includes saved image file paths in structured JSON responses', async () => {
      const imageContentResponse = {
        content: [
          {
            type: 'text' as const,
            text: 'Took a screenshot.',
          },
          {
            type: 'image' as const,
            data: Buffer.from('image data').toString('base64'),
            mimeType: 'image/png',
          },
        ],
        structuredContent: {
          message: 'Took a screenshot.',
        },
      };
      let filePath: string | undefined;
      try {
        const response = await handleResponse(imageContentResponse, 'json');
        const parsed = JSON.parse(response) as {
          message: string;
          images: Array<{filePath: string; mimeType: string}>;
        };
        assert.strictEqual(parsed.message, 'Took a screenshot.');
        assert.strictEqual(parsed.images.length, 1);
        assert.strictEqual(parsed.images[0].mimeType, 'image/png');
        filePath = parsed.images[0].filePath;
        assert.ok(filePath.endsWith('.png'));
        assert.ok(existsSync(filePath));
      } finally {
        if (filePath) {
          rmSync(dirname(filePath), {recursive: true, force: true});
        }
      }
    });

    it('uses the webp extension for WebP images', async () => {
      const webpContentResponse = {
        content: [
          {
            type: 'image' as const,
            data: 'base64data',
            mimeType: 'image/webp',
          },
        ],
        structuredContent: {},
      };
      const response = await handleResponse(webpContentResponse, 'md');
      assert.ok(response.includes('.webp'));
    });
  });
});

describe('daemon response deadline', () => {
  function setupDeadlineTest(runtimeDir: string) {
    sinon
      .stub(process, 'env')
      .value({...process.env, XDG_RUNTIME_DIR: runtimeDir});
    const pidFile = getPidFilePath('');
    mkdirSync(dirname(pidFile), {recursive: true, mode: 0o700});
    writeFileSync(pidFile, String(process.pid), {mode: 0o600});
    if (!IS_WINDOWS) {
      const socketPath = getSocketPath('');
      const socketStats = sinon.createStubInstance(fs.Stats);
      socketStats.isSymbolicLink.returns(false);
      socketStats.isSocket.returns(true);
      socketStats.uid = process.getuid ? process.getuid() : 0;
      sinon
        .stub(fs, 'lstatSync')
        .callThrough()
        .withArgs(socketPath)
        .returns(socketStats);
    }
    sinon
      .stub(fs, 'readFileSync')
      .callThrough()
      .withArgs(`/proc/${process.pid}/cmdline`, 'utf-8')
      .returns(`node\0${DAEMON_SCRIPT_PATH}\0`);
    sinon.stub(childProcess, 'execFileSync').returns(DAEMON_SCRIPT_PATH);
    const socket = new net.Socket();
    sinon.stub(socket, 'write').returns(true);
    sinon.stub(socket, 'end').returns(socket);
    const destroy = sinon.stub(socket, 'destroy').returns(socket);
    sinon.stub(net, 'createConnection').returns(socket);
    return {socket, destroy};
  }

  it('uses a 180s default deadline for invoke_tool regardless of args.timeout', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    const {socket, destroy} = setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const result = sendCommand(
      {method: 'invoke_tool', tool: 'lighthouse_audit', args: {}},
      '',
    );
    const expected = {success: true, result: 'done', error: null};
    const received = result.catch((error: unknown) => error);
    await clock.tickAsync(179_999);
    sinon.assert.notCalled(destroy);
    socket.emit('data', Buffer.from(JSON.stringify(expected) + '\0'));
    assert.deepStrictEqual(await received, expected);
  });

  it('times out at 180s when invoke_tool never responds', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    const {destroy} = setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const result = sendCommand(
      {method: 'invoke_tool', tool: 'wait_for', args: {timeout: 5000}},
      '',
    );
    const assertion = assert.rejects(
      result,
      /Timeout waiting for daemon response after 180000ms/,
    );
    await clock.tickAsync(DEFAULT_RPC_TIMEOUT_MS - 1);
    sinon.assert.notCalled(destroy);
    await clock.tickAsync(1);
    await assertion;
    sinon.assert.calledOnceWithExactly(destroy);
  });

  it('does not extend the default RPC deadline from tool args.timeout', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    const {destroy} = setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const result = sendCommand(
      {method: 'invoke_tool', tool: 'wait_for', args: {timeout: 300_000}},
      '',
    );
    const assertion = assert.rejects(
      result,
      /Timeout waiting for daemon response after 180000ms/,
    );
    await clock.tickAsync(DEFAULT_RPC_TIMEOUT_MS - 1);
    sinon.assert.notCalled(destroy);
    await clock.tickAsync(1);
    await assertion;
    sinon.assert.calledOnceWithExactly(destroy);
  });

  it('status still times out at exactly 60 seconds', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    const {destroy} = setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const assertion = assert.rejects(
      sendCommand({method: 'status'}, ''),
      /Timeout waiting for daemon response/,
    );
    await clock.tickAsync(59_999);
    sinon.assert.notCalled(destroy);
    await clock.tickAsync(1);
    await assertion;
    sinon.assert.calledOnceWithExactly(destroy);
  });

  for (const timeout of [undefined, 0, -1, NaN, Infinity]) {
    it(`keeps the 180s default deadline when tool args.timeout is ${timeout}`, async () => {
      using dir = createTempDir('cdm-deadline-test-');
      const {destroy} = setupDeadlineTest(dir.path);
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'],
      });
      const result = sendCommand(
        {method: 'invoke_tool', tool: 'wait_for', args: {timeout}},
        '',
      );
      const assertion = assert.rejects(
        result,
        /Timeout waiting for daemon response/,
      );
      await clock.tickAsync(DEFAULT_RPC_TIMEOUT_MS - 1);
      sinon.assert.notCalled(destroy);
      await clock.tickAsync(1);
      await assertion;
      sinon.assert.calledOnceWithExactly(destroy);
    });
  }

  it('clamps an explicit RPC timeout above MAX_SET_TIMEOUT_MS', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    const {destroy} = setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const result = sendCommand(
      {method: 'invoke_tool', tool: 'wait_for', args: {}},
      '',
      MAX_SET_TIMEOUT_MS + 60_000,
    );
    const assertion = assert.rejects(
      result,
      /Timeout waiting for daemon response/,
    );
    await clock.tickAsync(MAX_SET_TIMEOUT_MS - 1);
    sinon.assert.notCalled(destroy);
    await clock.tickAsync(1);
    await assertion;
  });

  it('preserves an explicit socket deadline', async () => {
    using dir = createTempDir('cdm-deadline-test-');
    setupDeadlineTest(dir.path);
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const assertion = assert.rejects(
      sendCommand(
        {method: 'invoke_tool', tool: 'wait_for', args: {timeout: 120_000}},
        '',
        1000,
      ),
      /Timeout waiting for daemon response/,
    );
    await clock.tickAsync(1000);
    await assertion;
  });
});
