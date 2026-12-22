// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import {logger} from './utils/logger.js';

const TOKEN_FILE_VERSION = 1;
const MAX_TOKEN_FILE_BYTES = 1024 * 1024;
const CONFIG_DIR_NAME = 'chrome-devtools-mcp';
const TOKEN_FILE_NAME = 'auth-tokens.json';

export interface StoredAuthToken {
  token: string;
  issuedAt: string;
}

export interface AuthTokensFilePathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: string;
}

class AuthTokenFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthTokenFileError';
  }
}

function formatSafeErrorForLog(error: unknown): string {
  if (error instanceof AuthTokenFileError) {
    return error.message;
  }
  if (error instanceof Error) {
    if ('code' in error && typeof error.code === 'string') {
      return error.code;
    }
    return error.name;
  }
  return 'UnknownError';
}

/**
 * Returns the platform-appropriate path for `auth-tokens.json`:
 * - Unix: `$XDG_CONFIG_HOME/chrome-devtools-mcp/auth-tokens.json` (falling back
 *   to `~/.config/chrome-devtools-mcp/auth-tokens.json`).
 * - Windows: `%LOCALAPPDATA%/chrome-devtools-mcp/auth-tokens.json` (falling
 *   back to `%USERPROFILE%/AppData/Local/chrome-devtools-mcp/auth-tokens.json`).
 */
export function getAuthTokensFilePath(
  options: AuthTokensFilePathOptions = {},
): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? os.platform();
  const pathModule = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA'];
    const baseDir =
      localAppData && pathModule.isAbsolute(localAppData)
        ? localAppData
        : pathModule.join(options.homedir ?? os.homedir(), 'AppData', 'Local');
    return pathModule.join(baseDir, CONFIG_DIR_NAME, TOKEN_FILE_NAME);
  }
  const xdgConfigHome = env['XDG_CONFIG_HOME'];
  const baseDir =
    xdgConfigHome && pathModule.isAbsolute(xdgConfigHome)
      ? xdgConfigHome
      : pathModule.join(options.homedir ?? os.homedir(), '.config');
  return pathModule.join(baseDir, CONFIG_DIR_NAME, TOKEN_FILE_NAME);
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function openSecurePosixDir(
  dirPath: string,
  create: boolean,
): {fd: number; stats: fs.Stats} {
  if (create) {
    fs.mkdirSync(dirPath, {recursive: true, mode: 0o700});
  }
  const flags =
    fs.constants.O_RDONLY |
    (fs.constants.O_DIRECTORY ?? 0) |
    (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(dirPath, flags);
  try {
    const stats = fs.fstatSync(fd);
    if (!stats.isDirectory()) {
      throw new AuthTokenFileError(
        `Auth token directory ${dirPath} is not a directory.`,
      );
    }
    const currentUid = process.geteuid?.();
    if (currentUid !== undefined && stats.uid !== currentUid) {
      throw new AuthTokenFileError(
        `Auth token directory ${dirPath} is not owned by the current user.`,
      );
    }
    if ((stats.mode & 0o077) !== 0) {
      if (create) {
        fs.fchmodSync(fd, 0o700);
      } else {
        throw new AuthTokenFileError(
          `Auth token directory ${dirPath} has insecure permissions.`,
        );
      }
    }
    return {fd, stats};
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function assertSameInode(dirPath: string, expected: fs.Stats): void {
  const current = fs.lstatSync(dirPath);
  if (
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino
  ) {
    throw new AuthTokenFileError(
      `Auth token directory ${dirPath} changed during file operation.`,
    );
  }
}

function parseTokenFile(content: string): Map<string, StoredAuthToken> {
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return new Map();
  }
  if (!('version' in parsed) || parsed.version !== TOKEN_FILE_VERSION) {
    return new Map();
  }
  if (
    !('tokens' in parsed) ||
    typeof parsed.tokens !== 'object' ||
    parsed.tokens === null ||
    Array.isArray(parsed.tokens)
  ) {
    return new Map();
  }

  const result = new Map<string, StoredAuthToken>();
  for (const [key, entry] of Object.entries(parsed.tokens)) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      'token' in entry &&
      typeof entry.token === 'string' &&
      entry.token.trim().length > 0 &&
      'issuedAt' in entry &&
      typeof entry.issuedAt === 'string'
    ) {
      result.set(key, {token: entry.token, issuedAt: entry.issuedAt});
    }
  }
  return result;
}

function serializeTokenFile(entries: Map<string, StoredAuthToken>): string {
  const tokens: Record<string, StoredAuthToken> = Object.create(null);
  for (const [key, entry] of entries) {
    tokens[key] = entry;
  }
  return JSON.stringify({version: TOKEN_FILE_VERSION, tokens}, null, 2) + '\n';
}

/**
 * Reads and validates `auth-tokens.json` without following symlinks. Returns
 * `null` when the file does not exist, fails ownership/permission checks, or
 * cannot be parsed.
 */
export function readAuthTokenFile(
  filePath: string,
): Map<string, StoredAuthToken> | null {
  const isWindows = os.platform() === 'win32';
  const dirPath = path.dirname(filePath);
  let dirHandle: {fd: number; stats: fs.Stats} | undefined;
  let fileFd = -1;

  try {
    if (isWindows) {
      const dirStats = fs.lstatSync(dirPath);
      if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
        throw new AuthTokenFileError(
          `Auth token directory ${dirPath} is not a directory.`,
        );
      }
      const lstats = fs.lstatSync(filePath);
      if (lstats.isSymbolicLink() || !lstats.isFile()) {
        throw new AuthTokenFileError(
          `Auth token file ${filePath} is not a regular file.`,
        );
      }
      fileFd = fs.openSync(filePath, fs.constants.O_RDONLY);
    } else {
      dirHandle = openSecurePosixDir(dirPath, false);
      fileFd = fs.openSync(
        filePath,
        fs.constants.O_RDONLY |
          (fs.constants.O_NOFOLLOW ?? 0) |
          (fs.constants.O_NONBLOCK ?? 0),
      );
      assertSameInode(dirPath, dirHandle.stats);
    }

    const stats = fs.fstatSync(fileFd);
    if (!stats.isFile()) {
      throw new AuthTokenFileError(
        `Auth token file ${filePath} is not a regular file.`,
      );
    }
    if (stats.size > MAX_TOKEN_FILE_BYTES) {
      throw new AuthTokenFileError(
        `Auth token file ${filePath} exceeds maximum size.`,
      );
    }
    if (!isWindows) {
      const currentUid = process.geteuid?.();
      if (currentUid !== undefined && stats.uid !== currentUid) {
        throw new AuthTokenFileError(
          `Auth token file ${filePath} is not owned by the current user.`,
        );
      }
      if ((stats.mode & 0o077) !== 0) {
        throw new AuthTokenFileError(
          `Auth token file ${filePath} has insecure permissions.`,
        );
      }
    }

    const content = fs.readFileSync(fileFd, 'utf8');
    return parseTokenFile(content);
  } catch (error) {
    if (!isEnoent(error)) {
      logger?.(
        `Ignoring auth token file ${filePath}: ${formatSafeErrorForLog(error)}`,
      );
    }
    return null;
  } finally {
    if (fileFd !== -1) {
      fs.closeSync(fileFd);
    }
    if (dirHandle !== undefined) {
      fs.closeSync(dirHandle.fd);
    }
  }
}

/**
 * Atomically writes `auth-tokens.json` with `0700` directory and `0600` file
 * permissions using an exclusive temp file and rename. Returns `true` when the
 * file is persisted, or `false` if writing fails.
 */
export function writeAuthTokenFile(
  filePath: string,
  entries: Map<string, StoredAuthToken>,
): boolean {
  const isWindows = os.platform() === 'win32';
  const dirPath = path.dirname(filePath);
  let dirHandle: {fd: number; stats: fs.Stats} | undefined;
  let tempPath: string | undefined;

  try {
    if (isWindows) {
      fs.mkdirSync(dirPath, {recursive: true});
      const dirStats = fs.lstatSync(dirPath);
      if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
        throw new AuthTokenFileError(
          `Auth token directory ${dirPath} is not a directory.`,
        );
      }
    } else {
      dirHandle = openSecurePosixDir(dirPath, true);
    }

    const payload = serializeTokenFile(entries);
    const nonce = crypto.randomBytes(12).toString('hex');
    const candidateTempPath = path.join(
      dirPath,
      `.auth-tokens.${process.pid}.${nonce}.tmp`,
    );

    const openFlags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (isWindows ? 0 : (fs.constants.O_NOFOLLOW ?? 0));
    const fd = fs.openSync(candidateTempPath, openFlags, 0o600);
    tempPath = candidateTempPath;
    try {
      if (!isWindows) {
        fs.fchmodSync(fd, 0o600);
      }
      fs.writeFileSync(fd, payload, 'utf8');
    } finally {
      fs.closeSync(fd);
    }

    if (dirHandle !== undefined) {
      assertSameInode(dirPath, dirHandle.stats);
    }
    fs.renameSync(tempPath, filePath);
    tempPath = undefined;
    return true;
  } catch (error) {
    logger?.(
      `Failed to persist auth tokens to ${filePath}: ${formatSafeErrorForLog(error)}`,
    );
    return false;
  } finally {
    if (tempPath !== undefined) {
      try {
        fs.rmSync(tempPath, {force: true});
      } catch {
        // Best-effort cleanup; do not leak dirHandle.fd or throw.
      }
    }
    if (dirHandle !== undefined) {
      fs.closeSync(dirHandle.fd);
    }
  }
}
