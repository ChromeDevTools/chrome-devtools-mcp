/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {describe, it} from 'node:test';

import {downloadBehaviorFor} from '../../src/utils/downloadsDir.js';
import {createTempDir, createTempFile} from '../utils.js';

describe('downloadsDir', () => {
  it('creates a missing nested directory', () => {
    using dir = createTempDir('downloads-dir-');
    const nested = path.join(dir.path, 'a', 'b');
    downloadBehaviorFor(nested);
    assert.ok(fs.statSync(nested).isDirectory());
  });

  it('accepts an existing directory', () => {
    using dir = createTempDir('downloads-dir-');
    downloadBehaviorFor(dir.path);
    assert.ok(fs.statSync(dir.path).isDirectory());
  });

  it('refuses a path that is a file with the error code', () => {
    using file = createTempFile('not a dir', 'not-a-dir.txt');
    assert.throws(
      () => downloadBehaviorFor(file.path),
      /Invalid downloadsDir .*\. Could not create the directory \(EEXIST\)\./,
    );
  });

  it(
    'creates a missing directory readable only by the current user',
    {
      skip: process.platform === 'win32',
    },
    () => {
      using dir = createTempDir('downloads-dir-');
      const nested = path.join(dir.path, 'downloads');
      downloadBehaviorFor(nested);
      assert.strictEqual(fs.statSync(nested).mode & 0o777, 0o700);
    },
  );

  it(
    'refuses a directory accessible by group or others',
    {
      skip: process.platform === 'win32',
    },
    () => {
      using dir = createTempDir('downloads-dir-');
      fs.chmodSync(dir.path, 0o755);
      assert.throws(
        () => downloadBehaviorFor(dir.path),
        /has insecure permissions/,
      );
    },
  );

  it('returns no download behavior when downloadsDir is unset', () => {
    assert.strictEqual(downloadBehaviorFor(undefined), undefined);
  });

  it('returns an allow download behavior for downloadsDir', () => {
    using dir = createTempDir('downloads-dir-');
    assert.deepStrictEqual(downloadBehaviorFor(dir.path), {
      policy: 'allow',
      downloadPath: dir.path,
    });
  });
});
