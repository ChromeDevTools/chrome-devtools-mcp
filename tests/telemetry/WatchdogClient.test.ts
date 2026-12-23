// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {ChildProcess} from 'node:child_process';
import {Writable} from 'node:stream';
import {describe, it, beforeEach} from 'node:test';
import sinon from 'sinon';

import {OsType, WatchdogMessageType} from '../../src/telemetry/types.js';
import {WatchdogClient} from '../../src/telemetry/WatchdogClient.js';

describe('WatchdogClient', () => {
  let spawnStub: sinon.SinonStub;
  let stdinStub: sinon.SinonStubbedInstance<Writable>;
  let mockChildProcess: sinon.SinonStubbedInstance<ChildProcess>;

  beforeEach(() => {
    stdinStub = sinon.createStubInstance(Writable);
    mockChildProcess = sinon.createStubInstance(ChildProcess);
    spawnStub = sinon.stub().returns(mockChildProcess);

    Object.defineProperty(mockChildProcess, 'stdin', {
      value: stdinStub,
      writable: true,
    });
    Object.defineProperty(mockChildProcess, 'pid', {
      value: 12345,
      writable: true,
    });
  });

  it('spawns watchdog process with correct arguments', () => {
    new WatchdogClient(
      {
        parentPid: 100,
        appVersion: '1.2.3',
        osType: OsType.OS_TYPE_MACOS,
        sessionId: 'session-1',
        clearcutEndpoint: 'http://127.0.0.1:1234',
      },
      {spawn: spawnStub},
    );

    sinon.assert.calledOnceWithExactly(
      spawnStub,
      process.execPath,
      [
        sinon.match(/watchdog[/\\]main\.js$/),
        '--parent-pid=100',
        '--app-version=1.2.3',
        '--os-type=2',
        '--session-id=session-1',
        '--clearcut-endpoint=http://127.0.0.1:1234',
      ],
      {stdio: ['pipe', 'ignore', 'ignore'], detached: true, windowsHide: true},
    );
  });

  it('passes log-file argument if provided', () => {
    new WatchdogClient(
      {
        parentPid: 100,
        appVersion: '1.0.0',
        osType: OsType.OS_TYPE_LINUX,
        sessionId: 'session-1',
        clearcutEndpoint: 'http://127.0.0.1:1234',
        logFile: '/tmp/test.log',
      },
      {spawn: spawnStub},
    );

    const cmdArgs = spawnStub.firstCall.args[1];
    assert.ok(
      cmdArgs.includes('--log-file=/tmp/test.log'),
      'Arguments should include log file path',
    );
  });

  it('sends IPC messages via stdin', () => {
    const client = new WatchdogClient(
      {
        parentPid: 100,
        appVersion: '1.0.0',
        osType: OsType.OS_TYPE_LINUX,
        sessionId: 'session-1',
        clearcutEndpoint: 'http://127.0.0.1:1234',
      },
      {spawn: spawnStub},
    );

    const msg = {type: WatchdogMessageType.LOG_EVENT, payload: {}};
    client.send(msg);

    assert.ok(
      stdinStub.write.calledOnce,
      'Expected `stdin.write` to be called',
    );

    const writtenData = stdinStub.write.firstCall.args[0];
    assert.strictEqual(
      writtenData.trim(),
      JSON.stringify(msg),
      'Written data should match expected JSON message',
    );
  });

  it('handles write errors gracefully', () => {
    const client = new WatchdogClient(
      {
        parentPid: 100,
        appVersion: '1.0.0',
        osType: OsType.OS_TYPE_LINUX,
        sessionId: 'session-1',
        clearcutEndpoint: 'http://127.0.0.1:1234',
      },
      {spawn: spawnStub},
    );

    stdinStub.write.throws(new Error('EPIPE'));

    assert.doesNotThrow(() => {
      client.send({type: WatchdogMessageType.LOG_EVENT, payload: {}});
    }, 'Client should catch and ignore write errors');
  });

  it('handles async stdin errors without crashing', async () => {
    let writes = 0;
    const stdin = new Writable({
      write(_chunk, _encoding, callback) {
        writes++;
        setImmediate(() => {
          const error: NodeJS.ErrnoException = new Error('write EPIPE');
          error.code = 'EPIPE';
          callback(error);
        });
      },
    });
    Object.defineProperty(mockChildProcess, 'stdin', {
      value: stdin,
      writable: true,
    });

    const client = new WatchdogClient(
      {
        parentPid: 100,
        appVersion: '1.0.0',
        osType: OsType.OS_TYPE_LINUX,
        sessionId: 'session-1',
        clearcutEndpoint: 'http://127.0.0.1:1234',
      },
      {spawn: spawnStub},
    );

    const closed = new Promise<void>(resolve => {
      stdin.once('close', resolve);
    });
    client.send({type: WatchdogMessageType.LOG_EVENT, payload: {}});
    await closed;

    assert.strictEqual(stdin.destroyed, true);
    client.send({type: WatchdogMessageType.LOG_EVENT, payload: {}});
    assert.strictEqual(writes, 1);
  });
});
