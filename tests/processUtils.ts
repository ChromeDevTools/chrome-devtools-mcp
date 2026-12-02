/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ChildProcess} from 'node:child_process';

export async function terminateProcess(
  proc: ChildProcess | null,
): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  await new Promise<void>(resolve => {
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
      }
      resolve();
    }, 3_000);
    proc.once('exit', onExit);
    try {
      proc.kill('SIGTERM');
    } catch {
      proc.off('exit', onExit);
      clearTimeout(timer);
      resolve();
    }
  });
}
