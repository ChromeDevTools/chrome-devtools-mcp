// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {execFileSync} from 'node:child_process';

import type {RawCommit} from './types.ts';

function runGit(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function findBaseCommit(projectRoot: string): string | undefined {
  try {
    const sha = runGit(
      [
        'log',
        '-n',
        '1',
        '--format=%H',
        '-G',
        '^  "version":',
        '--',
        'package.json',
      ],
      projectRoot,
    );
    return sha || undefined;
  } catch {
    return undefined;
  }
}

const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

export function collectCommitsSince(
  projectRoot: string,
  baseCommit?: string,
): RawCommit[] {
  if (!baseCommit) {
    return [];
  }
  if (!COMMIT_SHA_REGEX.test(baseCommit)) {
    throw new Error(`Invalid base commit SHA '${baseCommit}'.`);
  }

  const output = runGit(
    [
      'log',
      '--no-merges',
      `${baseCommit}..HEAD`,
      '--format=%H%x1f%s',
      '--',
      '.',
    ],
    projectRoot,
  );
  if (!output) {
    return [];
  }

  const commits: RawCommit[] = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const [sha, subject] = trimmed.split('\x1f');
    if (sha && subject) {
      commits.push({sha: sha.trim(), subject: subject.trim()});
    }
  }
  return commits;
}
