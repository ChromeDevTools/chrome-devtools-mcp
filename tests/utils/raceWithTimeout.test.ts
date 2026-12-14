// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {raceWithTimeout} from '../../src/utils/raceWithTimeout.js';

describe('raceWithTimeout', () => {
  it('returns the result and leaves no timer pending', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const createError = sinon.stub().returns(new Error('deadline'));
    const onTimeout = sinon.stub();

    const result = await raceWithTimeout(Promise.resolve('done'), {
      timeoutMs: 1000,
      createError,
      onTimeout,
    });

    assert.strictEqual(result, 'done');
    assert.strictEqual(clock.countTimers(), 0);
    sinon.assert.notCalled(createError);
    sinon.assert.notCalled(onTimeout);
  });

  it('rejects with the given error and calls onTimeout when the deadline wins', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const error = new Error('deadline');
    const createError = sinon.stub().returns(error);
    const onTimeout = sinon.stub();

    const result = raceWithTimeout(new Promise(() => {}), {
      timeoutMs: 1000,
      createError,
      onTimeout,
    });
    const assertion = assert.rejects(result, reason => reason === error);
    await clock.tickAsync(1000);
    await assertion;

    sinon.assert.calledOnceWithExactly(createError);
    sinon.assert.calledOnceWithExactly(onTimeout);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('propagates a rejection unchanged without calling onTimeout', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const failure = new Error('browser error');
    const createError = sinon.stub().returns(new Error('deadline'));
    const onTimeout = sinon.stub();

    await assert.rejects(
      raceWithTimeout(Promise.reject(failure), {
        timeoutMs: 1000,
        createError,
        onTimeout,
      }),
      reason => reason === failure,
    );

    sinon.assert.notCalled(createError);
    sinon.assert.notCalled(onTimeout);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('rejects with the abort reason without calling onTimeout', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const controller = new AbortController();
    const createError = sinon.stub().returns(new Error('deadline'));
    const onTimeout = sinon.stub();

    const result = raceWithTimeout(new Promise(() => {}), {
      timeoutMs: 1000,
      createError,
      signal: controller.signal,
      onTimeout,
    });
    controller.abort('request cancelled');

    await assert.rejects(result, reason => reason === 'request cancelled');
    sinon.assert.notCalled(createError);
    sinon.assert.notCalled(onTimeout);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('rejects an already-aborted signal without starting the deadline', async () => {
    const setTimeoutSpy = sinon.spy(globalThis, 'setTimeout');
    const createError = sinon.stub().returns(new Error('deadline'));
    const controller = new AbortController();
    controller.abort('request cancelled');

    const result = raceWithTimeout(new Promise(() => {}), {
      timeoutMs: 1000,
      createError,
      signal: controller.signal,
    });

    sinon.assert.notCalled(setTimeoutSpy);
    sinon.assert.notCalled(createError);
    await assert.rejects(result, reason => reason === 'request cancelled');
  });

  it('observes a late rejection after an already-aborted signal', async () => {
    const onUnhandledRejection = sinon.stub();
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const controller = new AbortController();
      controller.abort('request cancelled');
      const operation = Promise.withResolvers<void>();

      await assert.rejects(
        raceWithTimeout(operation.promise, {
          timeoutMs: 1000,
          createError: () => new Error('deadline'),
          signal: controller.signal,
        }),
        reason => reason === 'request cancelled',
      );
      operation.reject(new Error('late failure'));
      await new Promise(resolve => setImmediate(resolve));

      sinon.assert.notCalled(onUnhandledRejection);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });
});
