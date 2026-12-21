// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AUTH_TOKEN_HEADER = 'X-DevTools-Auth-Token';

/**
 * Normalizes a Chrome user data directory into a stable cache key. Resolves
 * symlinks when the directory exists, falls back to `path.resolve`, and
 * lowercases on Windows.
 */
export function normalizeAuthTokenKey(userDataDir: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync(userDataDir);
  } catch {
    resolved = path.resolve(userDataDir);
  }
  return os.platform() === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Extracts `X-DevTools-Auth-Token` from lowercased WebSocket upgrade response
 * headers. Returns `undefined` when the header is absent, empty, or repeated.
 */
export function extractAuthTokenFromHeaders(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const value = headers[AUTH_TOKEN_HEADER.toLowerCase()];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * In-memory cache of remote debugging auth tokens keyed by normalized Chrome
 * user data directory.
 */
export class AuthTokenStore {
  #tokens = new Map<string, string>();

  get(userDataDir: string): string | undefined {
    return this.#tokens.get(normalizeAuthTokenKey(userDataDir));
  }

  set(userDataDir: string, token: string): void {
    this.#tokens.set(normalizeAuthTokenKey(userDataDir), token);
  }

  delete(userDataDir: string): void {
    this.#tokens.delete(normalizeAuthTokenKey(userDataDir));
  }
}
