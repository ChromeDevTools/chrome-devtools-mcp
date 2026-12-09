// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {formatTagName, GITHUB_REPO} from './changelog.ts';
import {
  checkGhAuth,
  createTag,
  getFileContent,
  listCommitsForPath,
  tagExists,
} from './github.ts';
import type {MirrorCommit, TagReleaseResult} from './types.ts';
import {parsePackageVersion} from './utils.ts';

const VERSION_REGEX = /^\d+\.\d+\.\d+$/;
const COMMIT_SCAN_LIMIT = 30;

function readMirrorPackageVersion(ref: string): string {
  const version = parsePackageVersion(getFileContent('package.json', ref));
  if (!VERSION_REGEX.test(version)) {
    throw new Error(
      `Invalid version '${version}' in ${GITHUB_REPO} package.json at '${ref}'. Expected format 'x.y.z'.`,
    );
  }
  return version;
}

function findMirrorReleaseCommit(version: string): MirrorCommit {
  const commits = listCommitsForPath('package.json', 'main', COMMIT_SCAN_LIMIT);

  let releaseCommit: MirrorCommit | undefined;
  let sawPrecedingVersion = false;

  for (const commit of commits) {
    const commitVersion = readMirrorPackageVersion(commit.sha);
    if (commitVersion === version) {
      releaseCommit = commit;
    } else if (releaseCommit) {
      sawPrecedingVersion = true;
      break;
    }
  }

  if (!releaseCommit) {
    throw new Error(
      `Could not find a commit on ${GITHUB_REPO} main with package.json version '${version}'. Wait for Copybara to mirror the release CL.`,
    );
  }

  if (!sawPrecedingVersion && commits.length === COMMIT_SCAN_LIMIT) {
    throw new Error(
      `Could not locate the exact release commit introducing version '${version}' within the last ${COMMIT_SCAN_LIMIT} package.json commits on ${GITHUB_REPO} main.`,
    );
  }

  return releaseCommit;
}

export function runTagRelease(dryRun: boolean): TagReleaseResult {
  checkGhAuth();

  const version = readMirrorPackageVersion('main');
  const tagName = formatTagName(version);
  if (tagExists(tagName)) {
    throw new Error(
      `Tag '${tagName}' already exists on ${GITHUB_REPO}. If you just landed a release CL, wait for Copybara to mirror it to GitHub main.`,
    );
  }

  const commit = findMirrorReleaseCommit(version);
  if (!dryRun) {
    createTag(tagName, commit.sha);
  }

  return {tagName, commit};
}
