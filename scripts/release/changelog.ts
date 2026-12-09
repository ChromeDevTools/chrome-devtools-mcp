// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {RawCommit} from './types.ts';
import {escapeRegExp} from './utils.ts';

export const GITHUB_REPO = 'ChromeDevTools/chrome-devtools-mcp';
const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
const GITILES_REPO_URL =
  'https://chromium.googlesource.com/devtools/devtools-frontend';
export const TAG_PREFIX = 'chrome-devtools-mcp-v';
const FOR_AGENTS_PREFIX_REGEX = /^\[for_agents\]\s*/i;
const CHANGELOG_MARKER = '<!-- release-notes-start -->';

export function formatTagName(version: string): string {
  return `${TAG_PREFIX}${version}`;
}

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
  const compareUrl = `${GITHUB_REPO_URL}/compare/${formatTagName(previousVersion)}...${formatTagName(nextVersion)}`;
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

export function extractChangelogSection(
  changelogContent: string,
  version: string,
): string {
  const escaped = escapeRegExp(version);
  const headingRegex = new RegExp(
    `^##\\s+(?:\\[${escaped}\\]|${escaped})(?:\\(|\\s|$)`,
  );
  const lines = changelogContent.replaceAll('\r\n', '\n').split('\n');

  const startIndex = lines.findIndex(line => headingRegex.test(line));
  if (startIndex === -1) {
    throw new Error(
      `Could not find a CHANGELOG.md section for version '${version}'.`,
    );
  }

  let endIndex = lines.length;
  for (let i = startIndex + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) {
      endIndex = i;
      break;
    }
  }

  return lines.slice(startIndex, endIndex).join('\n').trim();
}
