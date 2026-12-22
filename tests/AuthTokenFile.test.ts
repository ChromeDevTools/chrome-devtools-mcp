// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  getAuthTokensFilePath,
  readAuthTokenFile,
  writeAuthTokenFile,
} from '../src/AuthTokenFile.js';
import {flushLogs, saveLogsToFile} from '../src/utils/logger.js';

import {createTempDir} from './utils.js';

describe('getAuthTokensFilePath', () => {
  it('uses XDG_CONFIG_HOME on Unix when absolute and falls back to ~/.config', () => {
    assert.strictEqual(
      getAuthTokensFilePath({
        env: {XDG_CONFIG_HOME: '/custom/xdg'},
        platform: 'linux',
        homedir: '/home/alice',
      }),
      '/custom/xdg/chrome-devtools-mcp/auth-tokens.json',
    );
    assert.strictEqual(
      getAuthTokensFilePath({
        env: {XDG_CONFIG_HOME: 'relative/path'},
        platform: 'darwin',
        homedir: '/Users/alice',
      }),
      '/Users/alice/.config/chrome-devtools-mcp/auth-tokens.json',
    );
  });

  it('uses LOCALAPPDATA on Windows when absolute with AppData/Local fallback', () => {
    assert.strictEqual(
      getAuthTokensFilePath({
        env: {LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'},
        platform: 'win32',
        homedir: 'C:\\Users\\alice',
      }),
      'C:\\Users\\alice\\AppData\\Local\\chrome-devtools-mcp\\auth-tokens.json',
    );
    assert.strictEqual(
      getAuthTokensFilePath({
        env: {LOCALAPPDATA: 'relative\\path'},
        platform: 'win32',
        homedir: 'C:\\Users\\alice',
      }),
      'C:\\Users\\alice\\AppData\\Local\\chrome-devtools-mcp\\auth-tokens.json',
    );
    assert.strictEqual(
      getAuthTokensFilePath({
        env: {},
        platform: 'win32',
        homedir: 'C:\\Users\\alice',
      }),
      'C:\\Users\\alice\\AppData\\Local\\chrome-devtools-mcp\\auth-tokens.json',
    );
  });
});

describe('AuthTokenFile', () => {
  it('writes v1 schema with 0700 dir and 0600 file', () => {
    using root = createTempDir('auth-token-file-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');

    const entries = new Map([
      ['/profile/a', {token: 'token-a', issuedAt: '2026-12-21T00:00:00Z'}],
      ['/profile/b', {token: 'token-b', issuedAt: '2026-12-21T01:00:00Z'}],
    ]);
    writeAuthTokenFile(filePath, entries);

    if (os.platform() !== 'win32') {
      assert.strictEqual(fs.statSync(tokenDir).mode & 0o777, 0o700);
      assert.strictEqual(fs.statSync(filePath).mode & 0o777, 0o600);
    }
    assert.deepStrictEqual(fs.readdirSync(tokenDir), ['auth-tokens.json']);

    const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.deepStrictEqual(raw, {
      version: 1,
      tokens: {
        '/profile/a': {token: 'token-a', issuedAt: '2026-12-21T00:00:00Z'},
        '/profile/b': {token: 'token-b', issuedAt: '2026-12-21T01:00:00Z'},
      },
    });
  });

  it('overwrites an existing token file atomically without leaving temp files', () => {
    using root = createTempDir('auth-token-file-overwrite-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');

    writeAuthTokenFile(
      filePath,
      new Map([['/a', {token: 'old', issuedAt: '2026-12-21T00:00:00Z'}]]),
    );
    writeAuthTokenFile(
      filePath,
      new Map([['/b', {token: 'new', issuedAt: '2026-12-21T01:00:00Z'}]]),
    );

    assert.deepStrictEqual(fs.readdirSync(tokenDir), ['auth-tokens.json']);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
      version: 1,
      tokens: {
        '/b': {token: 'new', issuedAt: '2026-12-21T01:00:00Z'},
      },
    });
  });

  it('serializes an empty map safely', () => {
    using root = createTempDir('auth-token-file-empty-');
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    writeAuthTokenFile(filePath, new Map());
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
      version: 1,
      tokens: {},
    });
  });

  it('serializes __proto__ keys safely', () => {
    using root = createTempDir('auth-token-file-proto-key-');
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    writeAuthTokenFile(
      filePath,
      new Map([
        ['__proto__', {token: 'proto-token', issuedAt: '2026-12-21T02:00:00Z'}],
      ]),
    );
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.ok(
      typeof parsed === 'object' &&
        parsed !== null &&
        'tokens' in parsed &&
        typeof parsed.tokens === 'object' &&
        parsed.tokens !== null,
    );
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(parsed.tokens, '__proto__'),
      true,
    );
    assert.deepStrictEqual(
      Object.getOwnPropertyDescriptor(parsed.tokens, '__proto__')?.value,
      {token: 'proto-token', issuedAt: '2026-12-21T02:00:00Z'},
    );
  });

  it('refuses to write when the parent directory is a symlink', () => {
    using root = createTempDir('auth-token-file-symlink-dir-');
    const victimDir = path.join(root.path, 'victim-dir');
    fs.mkdirSync(victimDir, {mode: 0o700});
    const symlinkDir = path.join(root.path, 'config-link');
    fs.symlinkSync(
      victimDir,
      symlinkDir,
      os.platform() === 'win32' ? 'junction' : 'dir',
    );

    const filePath = path.join(symlinkDir, 'auth-tokens.json');
    writeAuthTokenFile(
      filePath,
      new Map([['/p', {token: 'no', issuedAt: '2026-12-21T00:00:00Z'}]]),
    );

    assert.deepStrictEqual(fs.readdirSync(victimDir), []);
  });

  it('cleans up temp files and does not throw when rename fails', () => {
    using root = createTempDir('auth-token-file-rename-fail-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});
    fs.mkdirSync(filePath, {mode: 0o700});

    writeAuthTokenFile(
      filePath,
      new Map([['/p', {token: 'fail', issuedAt: '2026-12-21T00:00:00Z'}]]),
    );

    assert.strictEqual(fs.lstatSync(filePath).isDirectory(), true);
    assert.deepStrictEqual(fs.readdirSync(tokenDir), ['auth-tokens.json']);
  });

  if (os.platform() !== 'win32') {
    it('replaces a symlink at the token file atomically without writing through to its target', () => {
      using root = createTempDir('auth-token-file-write-symlink-');
      const tokenDir = path.join(root.path, 'config');
      fs.mkdirSync(tokenDir, {mode: 0o700});
      const victim = path.join(root.path, 'victim.txt');
      fs.writeFileSync(victim, 'untouched', {mode: 0o600});

      const filePath = path.join(tokenDir, 'auth-tokens.json');
      fs.symlinkSync(victim, filePath);

      writeAuthTokenFile(
        filePath,
        new Map([['/p', {token: 'fresh', issuedAt: '2026-12-21T00:00:00Z'}]]),
      );

      assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'untouched');
      assert.strictEqual(fs.lstatSync(filePath).isSymbolicLink(), false);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
        version: 1,
        tokens: {
          '/p': {token: 'fresh', issuedAt: '2026-12-21T00:00:00Z'},
        },
      });
    });

    it('tightens a 0755 directory to 0700 on write', () => {
      using root = createTempDir('auth-token-file-dir-write-mode-');
      const tokenDir = path.join(root.path, 'config');
      fs.mkdirSync(tokenDir, {mode: 0o755});
      fs.chmodSync(tokenDir, 0o755);
      const filePath = path.join(tokenDir, 'auth-tokens.json');

      writeAuthTokenFile(
        filePath,
        new Map([
          ['/p', {token: 'tightened', issuedAt: '2026-12-21T00:00:00Z'}],
        ]),
      );
      assert.strictEqual(fs.statSync(tokenDir).mode & 0o777, 0o700);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
        version: 1,
        tokens: {
          '/p': {token: 'tightened', issuedAt: '2026-12-21T00:00:00Z'},
        },
      });
    });
  }

  it('reads entries written by writeAuthTokenFile', () => {
    using root = createTempDir('auth-token-file-read-');
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');
    const entries = new Map([
      ['/profile/a', {token: 'token-a', issuedAt: '2026-12-21T00:00:00Z'}],
      ['/profile/b', {token: 'token-b', issuedAt: '2026-12-21T01:00:00Z'}],
    ]);
    writeAuthTokenFile(filePath, entries);

    assert.deepStrictEqual(readAuthTokenFile(filePath), entries);
  });

  it('returns null when the token file does not exist', () => {
    using root = createTempDir('auth-token-file-missing-');
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');
    assert.strictEqual(readAuthTokenFile(filePath), null);
  });

  it('returns null for corrupt JSON and logs fail-closed without leaking tokens', async () => {
    using root = createTempDir('auth-token-file-corrupt-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    const logPath = path.join(root.path, 'corrupt.log');
    const secretToken = 'secret-corrupt-token-value';
    fs.mkdirSync(tokenDir, {mode: 0o700});
    fs.writeFileSync(
      filePath,
      `{"version":1,"tokens":{"/p":{"token":"${secretToken}"`,
      {mode: 0o600},
    );

    const logStream = saveLogsToFile(logPath);
    try {
      assert.strictEqual(readAuthTokenFile(filePath), null);
    } finally {
      await flushLogs(logStream);
    }

    const logContent = fs.readFileSync(logPath, 'utf8');
    assert.ok(logContent.includes('SyntaxError'));
    assert.ok(!logContent.includes(secretToken));
  });

  it('returns an empty map for an unsupported schema version', () => {
    using root = createTempDir('auth-token-file-version-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});
    fs.writeFileSync(
      filePath,
      JSON.stringify({version: 99, tokens: {'/p': {token: 'x', issuedAt: ''}}}),
      {mode: 0o600},
    );
    assert.deepStrictEqual(readAuthTokenFile(filePath), new Map());
  });

  it('returns an empty map for invalid top-level or tokens JSON shapes', () => {
    using root = createTempDir('auth-token-file-invalid-shape-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});

    for (const payload of [
      '[]',
      'null',
      '"not-an-object"',
      JSON.stringify({version: 1, tokens: []}),
      JSON.stringify({version: 1, tokens: null}),
      JSON.stringify({version: 1}),
    ]) {
      fs.writeFileSync(filePath, payload, {mode: 0o600});
      assert.deepStrictEqual(readAuthTokenFile(filePath), new Map());
    }
  });

  it('filters out malformed token entries while keeping valid entries', () => {
    using root = createTempDir('auth-token-file-filter-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        tokens: {
          '/valid': {token: 'ok-token', issuedAt: '2026-12-21T00:00:00Z'},
          '/blank': {token: '   ', issuedAt: '2026-12-21T00:00:00Z'},
          '/no-issued': {token: 'missing-issued'},
          '/num-token': {token: 123, issuedAt: '2026-12-21T00:00:00Z'},
          '/null-entry': null,
          '/array-entry': ['a'],
        },
      }),
      {mode: 0o600},
    );

    assert.deepStrictEqual(
      readAuthTokenFile(filePath),
      new Map([
        ['/valid', {token: 'ok-token', issuedAt: '2026-12-21T00:00:00Z'}],
      ]),
    );
  });

  it('refuses to read when the parent directory is a symlink', () => {
    using root = createTempDir('auth-token-file-symlink-dir-read-');
    const victimDir = path.join(root.path, 'victim-dir');
    fs.mkdirSync(victimDir, {mode: 0o700});
    fs.writeFileSync(
      path.join(victimDir, 'auth-tokens.json'),
      JSON.stringify({
        version: 1,
        tokens: {'/p': {token: 'secret', issuedAt: '2026-12-21T00:00:00Z'}},
      }),
      {mode: 0o600},
    );
    const symlinkDir = path.join(root.path, 'config-link');
    fs.symlinkSync(
      victimDir,
      symlinkDir,
      os.platform() === 'win32' ? 'junction' : 'dir',
    );

    const filePath = path.join(symlinkDir, 'auth-tokens.json');
    assert.strictEqual(readAuthTokenFile(filePath), null);
  });

  it('returns null when the token file path is an existing directory', () => {
    using root = createTempDir('auth-token-file-is-dir-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});
    fs.mkdirSync(filePath, {mode: 0o700});
    assert.strictEqual(readAuthTokenFile(filePath), null);
  });

  it('returns null when the token file exceeds the maximum size', () => {
    using root = createTempDir('auth-token-file-oversize-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');
    fs.mkdirSync(tokenDir, {mode: 0o700});
    const oversized = JSON.stringify({
      version: 1,
      tokens: {
        '/p': {
          token: 'a'.repeat(1024 * 1024 + 1),
          issuedAt: '2026-12-21T00:00:00Z',
        },
      },
    });
    fs.writeFileSync(filePath, oversized, {mode: 0o600});
    assert.strictEqual(readAuthTokenFile(filePath), null);
  });

  if (os.platform() !== 'win32') {
    it('refuses to read a symlinked token file', () => {
      using root = createTempDir('auth-token-file-symlink-read-');
      const tokenDir = path.join(root.path, 'config');
      fs.mkdirSync(tokenDir, {mode: 0o700});
      const realFile = path.join(root.path, 'target.json');
      fs.writeFileSync(
        realFile,
        JSON.stringify({
          version: 1,
          tokens: {'/p': {token: 'secret', issuedAt: '2026-12-21T00:00:00Z'}},
        }),
        {mode: 0o600},
      );

      const symlinkPath = path.join(tokenDir, 'auth-tokens.json');
      fs.symlinkSync(realFile, symlinkPath);
      assert.strictEqual(readAuthTokenFile(symlinkPath), null);
    });

    it('refuses to read a token file with insecure permissions', () => {
      using root = createTempDir('auth-token-file-insecure-mode-');
      const tokenDir = path.join(root.path, 'config');
      fs.mkdirSync(tokenDir, {mode: 0o700});
      const filePath = path.join(tokenDir, 'auth-tokens.json');
      fs.writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          tokens: {'/p': {token: 'secret', issuedAt: '2026-12-21T00:00:00Z'}},
        }),
        {mode: 0o644},
      );
      fs.chmodSync(filePath, 0o644);
      assert.strictEqual(readAuthTokenFile(filePath), null);
    });

    it('rejects reading from a 0755 directory', () => {
      using root = createTempDir('auth-token-file-dir-read-mode-');
      const tokenDir = path.join(root.path, 'config');
      fs.mkdirSync(tokenDir, {mode: 0o755});
      fs.chmodSync(tokenDir, 0o755);
      const filePath = path.join(tokenDir, 'auth-tokens.json');
      fs.writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          tokens: {'/p': {token: 'secret', issuedAt: '2026-12-21T00:00:00Z'}},
        }),
        {mode: 0o600},
      );

      assert.strictEqual(readAuthTokenFile(filePath), null);
    });
  }
});
