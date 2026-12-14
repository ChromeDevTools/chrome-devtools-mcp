// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  fileUrlToPathWithPosixFallback,
  getTempFilePath,
  resolveCanonicalPath,
} from '../../src/utils/files.js';
import {createDisposableTempFile, createTempDir} from '../utils.js';

async function createSymlinkOrSkip(
  t: it.TestContext,
  target: string,
  symlinkPath: string,
  type?: 'dir' | 'file' | 'junction',
): Promise<boolean> {
  try {
    await fs.symlink(target, symlinkPath, type);
    return true;
  } catch (error) {
    if (
      os.platform() === 'win32' &&
      error instanceof Error &&
      'code' in error &&
      (error.code === 'EPERM' || error.code === 'EACCES')
    ) {
      t.skip('creating symlinks requires additional privileges on Windows');
      return false;
    }
    throw error;
  }
}

describe('resolveCanonicalPath', () => {
  it('should resolve an existing standard file path', async () => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const canonicalTmpDir = await fs.realpath(tmpDir.path);
    const filePath = path.join(tmpDir.path, 'test.txt');
    await fs.writeFile(filePath, 'hello');

    const resolved = await resolveCanonicalPath(filePath);
    assert.strictEqual(resolved, path.join(canonicalTmpDir, 'test.txt'));
  });

  it('should resolve a non-existent file whose parent directory exists', async () => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const canonicalTmpDir = await fs.realpath(tmpDir.path);
    const filePath = path.join(tmpDir.path, 'non-existent.txt');

    const resolved = await resolveCanonicalPath(filePath);
    assert.strictEqual(
      resolved,
      path.join(canonicalTmpDir, 'non-existent.txt'),
    );
  });

  it('should resolve a non-existent deeply nested file whose parent directories do not exist', async () => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const canonicalTmpDir = await fs.realpath(tmpDir.path);
    const filePath = path.join(
      tmpDir.path,
      'nested1',
      'nested2',
      'non-existent.txt',
    );

    const resolved = await resolveCanonicalPath(filePath);
    assert.strictEqual(
      resolved,
      path.join(canonicalTmpDir, 'nested1', 'nested2', 'non-existent.txt'),
    );
  });

  it('should resolve existing files with symlinks in path', async t => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const targetDir = path.join(tmpDir.path, 'target');
    await fs.mkdir(targetDir);
    const targetFile = path.join(targetDir, 'file.txt');
    await fs.writeFile(targetFile, 'hello');

    const symlinkDir = path.join(tmpDir.path, 'symlink_dir');
    const created = await createSymlinkOrSkip(t, targetDir, symlinkDir, 'dir');
    if (!created) {
      return;
    }

    const filePathWithSymlink = path.join(symlinkDir, 'file.txt');

    const resolved = await resolveCanonicalPath(filePathWithSymlink);
    const canonicalTargetDir = await fs.realpath(targetDir);
    assert.strictEqual(resolved, path.join(canonicalTargetDir, 'file.txt'));
  });

  it('should resolve non-existent files with symlinks in path', async t => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const targetDir = path.join(tmpDir.path, 'target');
    await fs.mkdir(targetDir);

    const symlinkDir = path.join(tmpDir.path, 'symlink_dir');
    const created = await createSymlinkOrSkip(t, targetDir, symlinkDir, 'dir');
    if (!created) {
      return;
    }

    const filePathWithSymlink = path.join(symlinkDir, 'non-existent.txt');

    const resolved = await resolveCanonicalPath(filePathWithSymlink);
    const canonicalTargetDir = await fs.realpath(targetDir);
    assert.strictEqual(
      resolved,
      path.join(canonicalTargetDir, 'non-existent.txt'),
    );
  });

  it('should resolve dangling symlink at the end of path', async t => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const canonicalTmpDir = await fs.realpath(tmpDir.path);
    const nonExistentTarget = path.join(tmpDir.path, 'non-existent-target.txt');
    const danglingSymlink = path.join(tmpDir.path, 'dangling-symlink.txt');
    const created = await createSymlinkOrSkip(
      t,
      nonExistentTarget,
      danglingSymlink,
    );
    if (!created) {
      return;
    }

    const resolved = await resolveCanonicalPath(danglingSymlink);
    assert.strictEqual(
      resolved,
      path.join(canonicalTmpDir, 'dangling-symlink.txt'),
    );
  });

  it('should resolve path with a dangling symlink directory in the middle', async t => {
    using tmpDir = createTempDir('resolve-canonical-test-');
    const canonicalTmpDir = await fs.realpath(tmpDir.path);
    const nonExistentTargetDir = path.join(tmpDir.path, 'non-existent-dir');
    const danglingSymlinkDir = path.join(tmpDir.path, 'dangling-dir');
    const created = await createSymlinkOrSkip(
      t,
      nonExistentTargetDir,
      danglingSymlinkDir,
      'dir',
    );
    if (!created) {
      return;
    }

    const filePath = path.join(danglingSymlinkDir, 'file.txt');
    const resolved = await resolveCanonicalPath(filePath);
    assert.strictEqual(
      resolved,
      path.join(canonicalTmpDir, 'dangling-dir', 'file.txt'),
    );
  });
});

describe('fileUrlToPathWithPosixFallback', () => {
  it('reads a host-less URL without a drive letter as POSIX on Windows', () => {
    assert.strictEqual(
      fileUrlToPathWithPosixFallback('file:///home/user/my%20project', true),
      '/home/user/my project',
    );
  });

  it('keeps drive-letter URLs as Windows paths', () => {
    assert.strictEqual(
      fileUrlToPathWithPosixFallback('file:///C:/src/app', true),
      'C:\\src\\app',
    );
    assert.strictEqual(
      fileUrlToPathWithPosixFallback('file:///c%3A/Users/user', true),
      'c:\\Users\\user',
    );
    assert.strictEqual(
      fileUrlToPathWithPosixFallback('file:///C|/src', true),
      'C:\\src',
    );
  });

  it('keeps UNC URLs as Windows paths', () => {
    assert.strictEqual(
      fileUrlToPathWithPosixFallback(
        'file://wsl.localhost/Ubuntu/home/user',
        true,
      ),
      '\\\\wsl.localhost\\Ubuntu\\home\\user',
    );
  });

  it('matches fileURLToPath on POSIX', () => {
    assert.strictEqual(
      fileUrlToPathWithPosixFallback('file:///home/user/my%20project', false),
      '/home/user/my project',
    );
  });
});

describe('getTempFilePath', () => {
  it('keeps the file under the created temp directory', async () => {
    using tempFile = await createDisposableTempFile('shot.png');
    const dir = path.dirname(tempFile.path);
    assert.strictEqual(path.basename(tempFile.path), 'shot.png');
    assert.ok(path.basename(dir).startsWith('chrome-devtools-mcp-'));
    assert.strictEqual(path.relative(dir, tempFile.path), 'shot.png');
  });

  for (const name of ['../escape.png', 'sub/shot.png', '..', '.', '']) {
    it(`rejects "${name}" instead of writing outside the temp directory`, async () => {
      await assert.rejects(getTempFilePath(name), /Invalid temp file name/);
    });
  }
});
