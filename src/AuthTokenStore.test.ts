// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {createTempDir} from '../tests/utils.js';

import {
  AuthTokenStore,
  extractAuthTokenFromHeaders,
  normalizeAuthTokenKey,
} from './AuthTokenStore.js';

describe('AuthTokenStore', () => {
  it('stores, overwrites, and deletes tokens for a userDataDir', () => {
    using dir = createTempDir('auth-token-store-');
    const store = new AuthTokenStore({filePath: null});

    assert.strictEqual(store.get(dir.path), undefined);

    store.set(dir.path, 'token-1');
    assert.strictEqual(store.get(dir.path), 'token-1');

    store.set(dir.path, 'token-2');
    assert.strictEqual(store.get(dir.path), 'token-2');

    store.delete(dir.path);
    assert.strictEqual(store.get(dir.path), undefined);
  });

  it('normalizes symlink paths to the same key', () => {
    using dir = createTempDir('auth-token-symlink-');
    const target = path.join(dir.path, 'profile');
    const link = path.join(dir.path, 'profile-link');
    fs.mkdirSync(target);
    fs.symlinkSync(
      target,
      link,
      os.platform() === 'win32' ? 'junction' : 'dir',
    );

    const store = new AuthTokenStore({filePath: null});
    store.set(link, 'token-via-link');
    assert.strictEqual(store.get(target), 'token-via-link');

    store.delete(target);
    assert.strictEqual(store.get(link), undefined);
  });

  it('falls back to path.resolve when userDataDir does not exist', () => {
    using dir = createTempDir('auth-token-missing-');
    const missingA = `${dir.path}${path.sep}sub${path.sep}..${path.sep}missing-profile`;
    const missingB = path.join(dir.path, 'missing-profile');
    const expected =
      os.platform() === 'win32'
        ? path.resolve(missingB).toLowerCase()
        : path.resolve(missingB);

    assert.notStrictEqual(missingA, missingB);
    assert.strictEqual(normalizeAuthTokenKey(missingA), expected);

    const store = new AuthTokenStore({filePath: null});
    store.set(missingA, 'token-missing');
    assert.strictEqual(store.get(missingB), 'token-missing');
  });

  it('normalizes case on Windows', () => {
    sinon.stub(os, 'platform').returns('win32');
    const upper = '/Users/Test/Chrome/Profile';
    const lower = '/users/test/chrome/profile';

    assert.strictEqual(
      normalizeAuthTokenKey(upper),
      path.resolve(lower).toLowerCase(),
    );

    const store = new AuthTokenStore({filePath: null});
    store.set(upper, 'win-token');
    assert.strictEqual(store.get(lower), 'win-token');
  });

  it('persists tokens across instances and merges updates for different profiles', () => {
    using root = createTempDir('auth-token-store-persist-');
    const profileA = path.join(root.path, 'profile-a');
    const profileB = path.join(root.path, 'profile-b');
    fs.mkdirSync(profileA);
    fs.mkdirSync(profileB);
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    const store1 = new AuthTokenStore({filePath});
    store1.set(profileA, 'token-a');

    const store2 = new AuthTokenStore({filePath});
    assert.strictEqual(store2.get(profileA), 'token-a');
    store2.set(profileB, 'token-b');

    const store3 = new AuthTokenStore({filePath});
    assert.strictEqual(store3.get(profileA), 'token-a');
    assert.strictEqual(store3.get(profileB), 'token-b');

    store3.delete(profileA);
    const store4 = new AuthTokenStore({filePath});
    assert.strictEqual(store4.get(profileA), undefined);
    assert.strictEqual(store4.get(profileB), 'token-b');
  });

  it('does not delete a newer on-disk token when expectedToken does not match', () => {
    using root = createTempDir('auth-token-store-stale-delete-');
    const profile = path.join(root.path, 'profile');
    fs.mkdirSync(profile);
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    const store1 = new AuthTokenStore({filePath});
    store1.set(profile, 'old-token');

    const store2 = new AuthTokenStore({filePath});
    store2.set(profile, 'new-token');

    store1.delete(profile, 'old-token');
    assert.strictEqual(store1.get(profile), 'new-token');
    assert.strictEqual(
      new AuthTokenStore({filePath}).get(profile),
      'new-token',
    );
  });

  it('picks up a fresher token written to disk by another process', () => {
    using root = createTempDir('auth-token-store-fresher-disk-');
    const profile = path.join(root.path, 'profile');
    fs.mkdirSync(profile);
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    const store1 = new AuthTokenStore({filePath});
    store1.set(profile, 'token-1');
    assert.strictEqual(store1.get(profile), 'token-1');

    const store2 = new AuthTokenStore({filePath});
    store2.set(profile, 'token-2');

    assert.strictEqual(store1.get(profile), 'token-2');
  });

  it('keeps an unpersisted in-memory token when disk write fails', () => {
    using root = createTempDir('auth-token-store-unpersisted-');
    const profile = path.join(root.path, 'profile');
    fs.mkdirSync(profile);
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    const store = new AuthTokenStore({filePath});
    store.set(profile, 'old-disk-token');

    sinon
      .stub(fs, 'renameSync')
      .throws(Object.assign(new Error('EACCES'), {code: 'EACCES'}));
    store.set(profile, 'new-memory-token');

    assert.strictEqual(store.get(profile), 'new-memory-token');
    assert.strictEqual(
      new AuthTokenStore({filePath}).get(profile),
      'old-disk-token',
    );
  });

  it('keeps an unpersisted in-memory token when delete expectedToken does not match', () => {
    using root = createTempDir('auth-token-store-unpersisted-delete-');
    const profile = path.join(root.path, 'profile');
    fs.mkdirSync(profile);
    const filePath = path.join(root.path, 'config', 'auth-tokens.json');

    const store = new AuthTokenStore({filePath});
    store.set(profile, 'old-disk-token');

    const renameStub = sinon
      .stub(fs, 'renameSync')
      .throws(Object.assign(new Error('EACCES'), {code: 'EACCES'}));
    store.set(profile, 'new-memory-token');
    renameStub.restore();

    store.delete(profile, 'other-token');
    assert.strictEqual(store.get(profile), 'new-memory-token');

    store.delete(profile, 'old-disk-token');
    assert.strictEqual(store.get(profile), 'new-memory-token');
  });

  it('does not create the file or directory when deleting from a missing file', () => {
    using root = createTempDir('auth-token-store-delete-missing-');
    const tokenDir = path.join(root.path, 'config');
    const filePath = path.join(tokenDir, 'auth-tokens.json');

    const store = new AuthTokenStore({filePath});
    store.delete(root.path);

    assert.strictEqual(fs.existsSync(tokenDir), false);
    assert.strictEqual(fs.existsSync(filePath), false);
  });

  it('falls back to in-memory mode when getAuthTokensFilePath throws', () => {
    using dir = createTempDir('auth-token-store-homedir-error-');
    sinon.stub(os, 'homedir').throws(new Error('no home'));
    const savedXdg = process.env['XDG_CONFIG_HOME'];
    const savedLocalAppData = process.env['LOCALAPPDATA'];
    delete process.env['XDG_CONFIG_HOME'];
    delete process.env['LOCALAPPDATA'];
    try {
      const store = new AuthTokenStore();
      store.set(dir.path, 'mem-only-token');
      assert.strictEqual(store.get(dir.path), 'mem-only-token');
    } finally {
      if (savedXdg !== undefined) {
        process.env['XDG_CONFIG_HOME'] = savedXdg;
      }
      if (savedLocalAppData !== undefined) {
        process.env['LOCALAPPDATA'] = savedLocalAppData;
      }
    }
  });
});

describe('extractAuthTokenFromHeaders', () => {
  it('returns the trimmed token string when present', () => {
    assert.strictEqual(
      extractAuthTokenFromHeaders({'x-devtools-auth-token': '  abc-123  '}),
      'abc-123',
    );
  });

  it('returns undefined when the header is missing, empty, or an array', () => {
    assert.strictEqual(extractAuthTokenFromHeaders({}), undefined);
    assert.strictEqual(
      extractAuthTokenFromHeaders({'x-devtools-auth-token': undefined}),
      undefined,
    );
    assert.strictEqual(
      extractAuthTokenFromHeaders({'x-devtools-auth-token': '   '}),
      undefined,
    );
    assert.strictEqual(
      extractAuthTokenFromHeaders({
        'x-devtools-auth-token': ['token-a', 'token-b'],
      }),
      undefined,
    );
  });
});
