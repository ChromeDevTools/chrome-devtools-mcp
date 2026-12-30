// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import childProcess, {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import {afterEach, beforeEach, describe, it} from 'node:test';
import sinon from 'sinon';

import {
  DAEMON_SCRIPT_PATH,
  getPidFilePath,
  getSocketPath,
  isDaemonRunning,
  IS_WINDOWS,
} from '../../src/daemon/utils.js';
import {createTempDir, spawnReadyProcess} from '../utils.js';

const SESSION_ID = 'aabbccdd-1122-3344-5566-77889900aabb';

describe('daemon pid handling', () => {
  let savedXdgRuntimeDir: string | undefined;

  beforeEach(() => {
    savedXdgRuntimeDir = process.env['XDG_RUNTIME_DIR'];
  });

  afterEach(() => {
    if (savedXdgRuntimeDir === undefined) {
      delete process.env['XDG_RUNTIME_DIR'];
    } else {
      process.env['XDG_RUNTIME_DIR'] = savedXdgRuntimeDir;
    }
  });

  function writePidFile(sessionId: string, contents: string): void {
    const pidFile = getPidFilePath(sessionId);
    fs.mkdirSync(path.dirname(pidFile), {recursive: true, mode: 0o700});
    fs.writeFileSync(pidFile, contents, {mode: 0o600});
  }

  describe('isDaemonRunning', () => {
    it('returns true when the pid file points to a live daemon process', async () => {
      using tempDir = createTempDir('cdm-daemon-utils-test-');
      process.env['XDG_RUNTIME_DIR'] = tempDir.path;
      using proc = await spawnReadyProcess([DAEMON_SCRIPT_PATH]);
      writePidFile(SESSION_ID, `${proc.pid}\n`);
      assert.strictEqual(isDaemonRunning(SESSION_ID), true);
    });

    it(
      'skips PowerShell inspection on Windows when the daemon named pipe exists',
      {skip: !IS_WINDOWS},
      async () => {
        using tempDir = createTempDir('cdm-daemon-utils-test-');
        process.env['XDG_RUNTIME_DIR'] = tempDir.path;
        using proc = await spawnReadyProcess([DAEMON_SCRIPT_PATH]);
        writePidFile(SESSION_ID, `${proc.pid}\n`);

        const server = net.createServer();
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen({path: getSocketPath(SESSION_ID)}, () => resolve());
        });

        try {
          const opendirSyncSpy = sinon.spy(fs, 'opendirSync');
          const execFileSyncSpy = sinon.spy(childProcess, 'execFileSync');

          assert.strictEqual(isDaemonRunning(SESSION_ID), true);
          sinon.assert.calledOnceWithExactly(opendirSyncSpy, '\\\\.\\pipe\\');
          sinon.assert.notCalled(execFileSyncSpy);

          // Subsequent checks in the same process hit verifiedDaemonPids.
          assert.strictEqual(isDaemonRunning(SESSION_ID), true);
          sinon.assert.calledOnce(opendirSyncSpy);
          sinon.assert.notCalled(execFileSyncSpy);
        } finally {
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      },
    );

    it('caches the verified process identity across repeated checks', async () => {
      using tempDir = createTempDir('cdm-daemon-utils-test-');
      process.env['XDG_RUNTIME_DIR'] = tempDir.path;
      using proc = await spawnReadyProcess([DAEMON_SCRIPT_PATH]);
      writePidFile(SESSION_ID, `${proc.pid}\n`);
      assert.strictEqual(isDaemonRunning(SESSION_ID), true);

      const readFileSyncSpy = sinon.spy(fs, 'readFileSync');
      const execFileSyncSpy = sinon.spy(childProcess, 'execFileSync');

      assert.strictEqual(isDaemonRunning(SESSION_ID), true);
      sinon.assert.calledOnceWithExactly(
        readFileSyncSpy,
        IS_WINDOWS ? getPidFilePath(SESSION_ID) : sinon.match.number,
        sinon.match('utf-8'),
      );
      sinon.assert.notCalled(execFileSyncSpy);

      proc.child.kill();
      await once(proc.child, 'exit', {signal: AbortSignal.timeout(10_000)});
      assert.strictEqual(isDaemonRunning(SESSION_ID), false);
    });

    it('falls back to true when command line lookup throws for a live process', async () => {
      using tempDir = createTempDir('cdm-daemon-utils-test-');
      process.env['XDG_RUNTIME_DIR'] = tempDir.path;
      using proc = await spawnReadyProcess();
      writePidFile(SESSION_ID, `${proc.pid}\n`);
      sinon
        .stub(fs, 'existsSync')
        .callThrough()
        .withArgs('/proc')
        .returns(false);
      sinon
        .stub(childProcess, 'execFileSync')
        .throws(new Error('lookup failed'));

      assert.strictEqual(isDaemonRunning(SESSION_ID), true);
    });

    it('falls back to true when command line lookup returns an empty string for a live process', async () => {
      using tempDir = createTempDir('cdm-daemon-utils-test-');
      process.env['XDG_RUNTIME_DIR'] = tempDir.path;
      using proc = await spawnReadyProcess();
      writePidFile(SESSION_ID, `${proc.pid}\n`);
      sinon
        .stub(fs, 'existsSync')
        .callThrough()
        .withArgs('/proc')
        .returns(false);
      sinon.stub(childProcess, 'execFileSync').returns('\r\n');

      assert.strictEqual(isDaemonRunning(SESSION_ID), true);
    });

    it('returns false when the pid file points to a dead process', async () => {
      using tempDir = createTempDir('cdm-daemon-utils-test-');
      process.env['XDG_RUNTIME_DIR'] = tempDir.path;
      const child = spawn(process.execPath, ['--version'], {stdio: 'ignore'});
      await once(child, 'exit');
      assert.ok(child.pid);
      // In theory the OS could reuse the pid between the child exiting and
      // this check, but pid reuse within milliseconds is practically
      // impossible on all supported platforms.
      writePidFile(SESSION_ID, `${child.pid}\n`);
      assert.strictEqual(isDaemonRunning(SESSION_ID), false);
    });
  });
});
