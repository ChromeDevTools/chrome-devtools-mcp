// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';
import path from 'node:path';

export function createVersionRegex(version: string): RegExp {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\d.])${escaped}(?![\\d.])`, 'g');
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
