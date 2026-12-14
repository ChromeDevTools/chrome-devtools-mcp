// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {raceWithSignal} from './raceWithSignal.js';

/**
 * Races `promise` against a deadline of `timeoutMs`, calling `onTimeout()`
 * only if the deadline wins — never on abort.
 *
 * The loser of the race is left running: Chrome DevTools MCP talks to
 * operations (a browser launch, an unpacked-extension install) that have no
 * cancel command, so the timeout bounds how long we WAIT, not how long the
 * work lasts. The timer is `unref()`d so a successful call cannot hold the
 * process open, and it is cleared on every exit path.
 */
export async function raceWithTimeout<T>(
  promise: Promise<T>,
  options: {
    timeoutMs: number;
    /** Called only when the deadline wins; rejects with the returned error. */
    createError: () => Error;
    signal?: AbortSignal;
    onTimeout?: () => void;
  },
): Promise<T> {
  const {timeoutMs, createError, signal, onTimeout} = options;
  if (signal?.aborted) {
    // raceWithSignal rejects at once and still observes a late rejection.
    return await raceWithSignal(promise, signal);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timeoutError: Error | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timeoutError = createError();
      reject(timeoutError);
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    const raced = Promise.race([promise, deadline]);
    return await (signal ? raceWithSignal(raced, signal) : raced);
  } catch (err) {
    // Identity, not message: an abort and a browser error must not be
    // mistaken for the deadline.
    if (timeoutError !== undefined && err === timeoutError) {
      onTimeout?.();
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
