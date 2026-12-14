// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {Deferred} from '../third_party/browser.js';

/**
 * Rejects with a Puppeteer `TimeoutError` with `message` if `promise` does not
 * settle within `timeout` ms. The timer is cleared when the race settles.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  options: {timeout: number; message: string},
): Promise<T> {
  return await Deferred.race([promise, Deferred.create<T>(options)]);
}
