// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  AuthTokenStore,
  extractAuthTokenFromHeaders,
  normalizeAuthTokenKey,
} from '../src/AuthTokenStore.js';

import {createTempDir} from './utils.js';

describe('AuthTokenStore', () => {
  it('stores, overwrites, and deletes tokens for a userDataDir', () => {
    using dir = createTempDir('auth-token-store-');
    const store = new AuthTokenStore();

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

    const store = new AuthTokenStore();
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

    const store = new AuthTokenStore();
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

    const store = new AuthTokenStore();
    store.set(upper, 'win-token');
    assert.strictEqual(store.get(lower), 'win-token');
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
