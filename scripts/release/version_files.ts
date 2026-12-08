// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';

import {updateJsonAtPath} from './json_path.ts';
import type {
  ExtraFileConfig,
  GenericExtraFile,
  JsonExtraFile,
} from './types.ts';
import {createVersionRegex, resolveProjectPath} from './utils.ts';

export function updateGenericVersionContent(
  content: string,
  previousVersion: string,
  nextVersion: string,
  fileLabel: string,
): string {
  const versionRegex = createVersionRegex(previousVersion);
  let inVersionBlock = false;
  let replacements = 0;

  const updatedLines = content.split('\n').map(line => {
    if (line.includes('x-release-please-start-version')) {
      inVersionBlock = true;
      return line;
    }
    if (line.includes('x-release-please-end')) {
      inVersionBlock = false;
      return line;
    }
    if (inVersionBlock || line.includes('x-release-please-version')) {
      const updated = line.replace(versionRegex, nextVersion);
      if (updated !== line) {
        replacements++;
        return updated;
      }
    }
    return line;
  });

  if (replacements === 0) {
    throw new Error(
      `No release-please version marker containing '${previousVersion}' found in ${fileLabel}.`,
    );
  }

  return updatedLines.join('\n');
}

export async function collectExtraFileUpdates(params: {
  projectRoot: string;
  extraFiles: ExtraFileConfig[];
  previousVersion: string;
  nextVersion: string;
}): Promise<Map<string, string>> {
  const {projectRoot, extraFiles, previousVersion, nextVersion} = params;
  const updates = new Map<string, string>();
  const jsonEntriesByPath = new Map<string, JsonExtraFile[]>();
  const genericEntries: GenericExtraFile[] = [];

  for (const entry of extraFiles) {
    if (entry.type === 'json') {
      const list = jsonEntriesByPath.get(entry.path) ?? [];
      list.push(entry);
      jsonEntriesByPath.set(entry.path, list);
    } else {
      genericEntries.push(entry);
    }
  }

  await Promise.all([
    ...[...jsonEntriesByPath].map(async ([relPath, entries]) => {
      const absPath = await resolveProjectPath(projectRoot, relPath);
      const parsed: unknown = JSON.parse(await fs.readFile(absPath, 'utf8'));
      for (const entry of entries) {
        updateJsonAtPath(
          parsed,
          entry.jsonpath,
          previousVersion,
          nextVersion,
          relPath,
        );
      }
      updates.set(relPath, `${JSON.stringify(parsed, null, 2)}\n`);
    }),
    ...genericEntries.map(async entry => {
      const absPath = await resolveProjectPath(projectRoot, entry.path);
      const content = await fs.readFile(absPath, 'utf8');
      const updated = updateGenericVersionContent(
        content,
        previousVersion,
        nextVersion,
        entry.path,
      );
      updates.set(entry.path, updated);
    }),
  ]);

  return updates;
}
