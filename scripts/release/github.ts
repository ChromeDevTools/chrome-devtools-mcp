// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {execFileSync} from 'node:child_process';

import {z} from 'zod';

import {GITHUB_REPO} from './changelog.ts';
import type {MirrorCommit} from './types.ts';
import {getErrorMessage} from './utils.ts';

const GitHubContentSchema = z.object({
  content: z.string(),
  encoding: z.literal('base64'),
});

const GitHubCommitSchema = z.object({
  sha: z.string(),
  commit: z.object({
    message: z.string(),
  }),
});

const GitHubCommitListSchema = z.array(GitHubCommitSchema);

const ExecErrorSchema = z.object({
  code: z.string().optional(),
  stderr: z.union([z.string(), z.instanceof(Buffer)]).optional(),
});

function toMirrorCommit(raw: z.infer<typeof GitHubCommitSchema>): MirrorCommit {
  const subject = raw.commit.message.split('\n')[0].trim();
  const gitOriginRevId = raw.commit.message.match(
    /^GitOrigin-RevId:\s*([0-9a-f]{7,40})\s*$/im,
  )?.[1];
  return {
    sha: raw.sha,
    subject,
    ...(gitOriginRevId ? {gitOriginRevId} : {}),
  };
}

function formatErrorOutput(value: string | Buffer | undefined): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('utf8').trim();
  }
  return '';
}

function runGh(args: string[]): string {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    const parsed = ExecErrorSchema.safeParse(error);
    if (parsed.success && parsed.data.code === 'ENOENT') {
      throw new Error(
        'GitHub CLI (`gh`) is not installed. Install it from https://cli.github.com/ and run `gh auth login`.',
      );
    }
    const stderr = parsed.success ? formatErrorOutput(parsed.data.stderr) : '';
    const detail = stderr || getErrorMessage(error);
    throw new Error(`\`gh ${args.join(' ')}\` failed: ${detail}`);
  }
}

function ghApiJson<T>(endpoint: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(runGh(['api', endpoint])));
}

export function checkGhAuth(): void {
  try {
    runGh(['auth', 'status']);
  } catch (error) {
    const message = getErrorMessage(error);
    if (message.includes('is not installed')) {
      throw error;
    }
    throw new Error(
      `GitHub CLI (\`gh\`) is not authenticated. Run \`gh auth login\` first.\n${message}`,
    );
  }
}

export function tagExists(tagName: string): boolean {
  const endpoint = `repos/${GITHUB_REPO}/git/ref/tags/${encodeURIComponent(tagName)}`;
  try {
    runGh(['api', endpoint]);
    return true;
  } catch (error) {
    if (getErrorMessage(error).includes('HTTP 404')) {
      return false;
    }
    throw error;
  }
}

export function getFileContent(filePath: string, ref: string): string {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const endpoint = `repos/${GITHUB_REPO}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
  const parsed = ghApiJson(endpoint, GitHubContentSchema);
  return Buffer.from(parsed.content, 'base64').toString('utf8');
}

export function listCommitsForPath(
  filePath: string,
  ref: string,
  perPage: number,
): MirrorCommit[] {
  const params = new URLSearchParams({
    sha: ref,
    path: filePath,
    per_page: String(perPage),
  });
  const endpoint = `repos/${GITHUB_REPO}/commits?${params.toString()}`;
  return ghApiJson(endpoint, GitHubCommitListSchema).map(toMirrorCommit);
}

export function createTag(tagName: string, targetCommit: string): void {
  runGh([
    'api',
    '--method',
    'POST',
    `repos/${GITHUB_REPO}/git/refs`,
    '-f',
    `ref=refs/tags/${tagName}`,
    '-f',
    `sha=${targetCommit}`,
  ]);
}
