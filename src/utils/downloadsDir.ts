/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';

import type {DownloadBehavior} from '../third_party/browser.js';

/**
 * Returns the Puppeteer download behavior for `--downloadsDir`, creating the
 * directory if it is missing, or `undefined` to keep Chrome's default
 * behavior. Throws if the path cannot be created as a directory, for example
 * because a file exists at the path.
 */
export function downloadBehaviorFor(
  downloadsDir: string | undefined,
): DownloadBehavior | undefined {
  if (!downloadsDir) {
    return undefined;
  }
  try {
    fs.mkdirSync(downloadsDir, {recursive: true});
  } catch (err) {
    const code =
      err instanceof Error && 'code' in err ? String(err.code) : 'unknown';
    throw new Error(
      `Invalid downloadsDir ${downloadsDir}. Could not create the directory (${code}).`,
      {cause: err},
    );
  }
  return {policy: 'allow', downloadPath: downloadsDir};
}
