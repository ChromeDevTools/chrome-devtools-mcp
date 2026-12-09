// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';
import path from 'node:path';

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createVersionRegex(version: string): RegExp {
  return new RegExp(`(?<![\\d.])${escapeRegExp(version)}(?![\\d.])`, 'g');
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parsePackageVersion(content: string): string {
  const raw: unknown = JSON.parse(content);
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('version' in raw) ||
    typeof raw.version !== 'string'
  ) {
    throw new Error('Could not read string "version" from package.json.');
  }
  return raw.version;
}

function isInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function resolveProjectPath(
  projectRoot: string,
  relPath: string,
): Promise<string> {
  if (!relPath || path.isAbsolute(relPath)) {
    throw new Error(`Invalid relative project path '${relPath}'.`);
  }

  const resolvedRoot = await fs.realpath(projectRoot);
  const absPath = path.resolve(resolvedRoot, relPath);
  if (!isInsideRoot(resolvedRoot, absPath)) {
    throw new Error(`Path '${relPath}' escapes project root.`);
  }

  const realPath = await fs.realpath(absPath);
  if (!isInsideRoot(resolvedRoot, realPath)) {
    throw new Error(`Path '${relPath}' resolves outside project root.`);
  }
  return realPath;
}
