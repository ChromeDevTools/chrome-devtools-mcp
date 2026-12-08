// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';
import path from 'node:path';

import semver from 'semver';
import {z} from 'zod';

import {generateChangelogSection, insertChangelogEntry} from './changelog.ts';
import {CONFIG_FILE, readExtraFilesConfig} from './config.ts';
import {collectCommitsSince, findBaseCommit} from './git.ts';
import type {ExtraFileConfig, ReleaseOptions, ReleaseResult} from './types.ts';
import {resolveProjectPath} from './utils.ts';
import {collectExtraFileUpdates} from './version_files.ts';

const PackageJsonSchema = z.object({version: z.string()});

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readCurrentVersion(projectRoot: string): Promise<string> {
  const packageJsonContent = await fs.readFile(
    path.join(projectRoot, 'package.json'),
    'utf8',
  );
  return PackageJsonSchema.parse(JSON.parse(packageJsonContent)).version;
}

export async function runRelease(
  options: ReleaseOptions,
): Promise<ReleaseResult> {
  const {bump, projectRoot, dryRun} = options;
  const date = new Date().toISOString().slice(0, 10);
  const previousVersion = await readCurrentVersion(projectRoot);
  const nextVersion = semver.inc(previousVersion, bump);
  if (!nextVersion) {
    throw new Error(
      `Failed to compute next '${bump}' version from '${previousVersion}'.`,
    );
  }

  const [extraFiles, hasPackageLock] = await Promise.all([
    readExtraFilesConfig(path.join(projectRoot, CONFIG_FILE)),
    fileExists(path.join(projectRoot, 'package-lock.json')),
  ]);

  const targetFiles: ExtraFileConfig[] = [
    {type: 'json', path: 'package.json', jsonpath: 'version'},
    ...extraFiles,
  ];
  if (hasPackageLock) {
    targetFiles.push(
      {type: 'json', path: 'package-lock.json', jsonpath: 'version'},
      {
        type: 'json',
        path: 'package-lock.json',
        jsonpath: "packages[''].version",
      },
    );
  }

  const [pendingWrites, existingChangelog] = await Promise.all([
    collectExtraFileUpdates({
      projectRoot,
      extraFiles: targetFiles,
      previousVersion,
      nextVersion,
    }),
    fs.readFile(path.join(projectRoot, 'CHANGELOG.md'), 'utf8'),
  ]);

  const baseCommit = findBaseCommit(projectRoot);
  const commits = collectCommitsSince(projectRoot, baseCommit);
  const changelogSection = generateChangelogSection({
    previousVersion,
    nextVersion,
    date,
    commits,
  });
  pendingWrites.set(
    'CHANGELOG.md',
    insertChangelogEntry(existingChangelog, changelogSection),
  );

  if (!dryRun) {
    await Promise.all(
      [...pendingWrites].map(async ([relPath, content]) => {
        const absPath = await resolveProjectPath(projectRoot, relPath);
        await fs.writeFile(absPath, content, 'utf8');
      }),
    );
  }

  return {
    previousVersion,
    nextVersion,
    baseCommit,
    updatedFiles: [...pendingWrites.keys()].sort(),
    changelogSection,
    commitTitle: `chore(main): release chrome-devtools-mcp ${nextVersion}`,
  };
}
