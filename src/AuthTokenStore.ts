// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  getAuthTokensFilePath,
  readAuthTokenFile,
  writeAuthTokenFile,
} from './AuthTokenFile.js';

export const AUTH_TOKEN_HEADER = 'X-DevTools-Auth-Token';

export interface AuthTokenStoreOptions {
  /**
   * Override the persistence file path. Pass `null` for an in-memory-only
   * store (for example in tests). Defaults to `getAuthTokensFilePath()`.
   */
  filePath?: string | null;
}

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
 * Cache of remote debugging auth tokens keyed by normalized Chrome user data
 * directory. Reads from a `0600` JSON file first so long-lived processes pick
 * up fresher tokens from other processes, falling back to memory when
 * persistence is disabled or a write fails.
 */
export class AuthTokenStore {
  #tokens = new Map<string, string>();
  #unpersistedKeys = new Set<string>();
  #filePath: string | null | undefined;

  constructor(options: AuthTokenStoreOptions = {}) {
    this.#filePath = options.filePath;
  }

  #resolveFilePath(): string | null {
    if (this.#filePath === undefined) {
      try {
        this.#filePath = getAuthTokensFilePath();
      } catch {
        this.#filePath = null;
      }
    }
    return this.#filePath;
  }

  get(userDataDir: string): string | undefined {
    const key = normalizeAuthTokenKey(userDataDir);
    const filePath = this.#resolveFilePath();
    if (filePath === null || this.#unpersistedKeys.has(key)) {
      return this.#tokens.get(key);
    }
    const persisted = readAuthTokenFile(filePath);
    if (persisted === null) {
      return this.#tokens.get(key);
    }
    const entry = persisted.get(key);
    if (entry !== undefined) {
      this.#tokens.set(key, entry.token);
      return entry.token;
    }
    this.#tokens.delete(key);
    return undefined;
  }

  set(userDataDir: string, token: string): void {
    const key = normalizeAuthTokenKey(userDataDir);
    this.#tokens.set(key, token);
    const filePath = this.#resolveFilePath();
    if (filePath === null) {
      return;
    }
    const entries = readAuthTokenFile(filePath) ?? new Map();
    entries.set(key, {token, issuedAt: new Date().toISOString()});
    if (writeAuthTokenFile(filePath, entries)) {
      this.#unpersistedKeys.delete(key);
    } else {
      this.#unpersistedKeys.add(key);
    }
  }

  delete(userDataDir: string, expectedToken?: string): void {
    const key = normalizeAuthTokenKey(userDataDir);
    const keptDifferentMemoryToken =
      expectedToken !== undefined &&
      this.#tokens.has(key) &&
      this.#tokens.get(key) !== expectedToken;
    if (!keptDifferentMemoryToken) {
      this.#tokens.delete(key);
    }
    const filePath = this.#resolveFilePath();
    if (filePath === null) {
      return;
    }
    const entries = readAuthTokenFile(filePath);
    if (!entries) {
      if (!keptDifferentMemoryToken) {
        this.#unpersistedKeys.delete(key);
      }
      return;
    }
    const existing = entries.get(key);
    if (
      !existing ||
      (expectedToken !== undefined && existing.token !== expectedToken)
    ) {
      if (!keptDifferentMemoryToken) {
        this.#unpersistedKeys.delete(key);
      }
      return;
    }
    entries.delete(key);
    if (writeAuthTokenFile(filePath, entries)) {
      if (!keptDifferentMemoryToken) {
        this.#unpersistedKeys.delete(key);
      }
    } else if (!keptDifferentMemoryToken) {
      this.#unpersistedKeys.add(key);
    }
  }
}
