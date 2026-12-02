/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';

import {assertSecureRuntimeDir} from '../daemon/utils.js';
import type {DownloadBehavior} from '../third_party/browser.js';

/**
 * Returns the Puppeteer download behavior for `--downloadsDir`, or
 * `undefined` to keep Chrome's default behavior. A missing directory is
 * created readable only by the current user. Throws if the path cannot be
 * created as a directory, or if it is a symbolic link, is owned by another
 * user, or is accessible by group or others.
 */
export function downloadBehaviorFor(
  downloadsDir: string | undefined,
): DownloadBehavior | undefined {
  if (!downloadsDir) {
    return undefined;
  }
  try {
    fs.mkdirSync(downloadsDir, {recursive: true, mode: 0o700});
  } catch (err) {
    const code =
      err instanceof Error && 'code' in err ? String(err.code) : 'unknown';
    throw new Error(
      `Invalid downloadsDir ${downloadsDir}. Could not create the directory (${code}).`,
      {cause: err},
    );
  }
  assertSecureRuntimeDir(downloadsDir);
  return {policy: 'allow', downloadPath: downloadsDir};
}
