// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {RawCommit} from './types.ts';

const GITHUB_REPO_URL = 'https://github.com/ChromeDevTools/chrome-devtools-mcp';
const GITILES_REPO_URL =
  'https://chromium.googlesource.com/devtools/devtools-frontend';
const TAG_PREFIX = 'chrome-devtools-mcp-v';
const FOR_AGENTS_PREFIX_REGEX = /^\[for_agents\]\s*/i;
const CHANGELOG_MARKER = '<!-- release-notes-start -->';

function formatCommitLine(commit: RawCommit): string {
  const shortSha = commit.sha.slice(0, 7);
  const subject = commit.subject.trim().replace(FOR_AGENTS_PREFIX_REGEX, '');
  const commitLink = `([${shortSha}](${GITILES_REPO_URL}/+/${commit.sha}))`;
  return `* ${subject} ${commitLink}`;
}

export function generateChangelogSection(params: {
  previousVersion: string;
  nextVersion: string;
  date: string;
  commits: RawCommit[];
}): string {
  const {previousVersion, nextVersion, date, commits} = params;
  const compareUrl = `${GITHUB_REPO_URL}/compare/${TAG_PREFIX}${previousVersion}...${TAG_PREFIX}${nextVersion}`;
  const header = `## [${nextVersion}](${compareUrl}) (${date})`;

  if (commits.length === 0) {
    return `${header}\n`;
  }

  const lines = commits.map(formatCommitLine).join('\n');
  return `${header}\n\n${lines}\n`;
}

export function insertChangelogEntry(
  existingChangelog: string,
  newSection: string,
): string {
  if (!existingChangelog.includes(CHANGELOG_MARKER)) {
    throw new Error(`Missing '${CHANGELOG_MARKER}' marker in CHANGELOG.md.`);
  }
  return existingChangelog.replace(
    CHANGELOG_MARKER,
    () => `${CHANGELOG_MARKER}\n\n${newSection.trimEnd()}`,
  );
}
