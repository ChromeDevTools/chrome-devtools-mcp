// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import process from 'node:process';
import {parseArgs, type ParseArgsOptionsConfig} from 'node:util';

import {GITHUB_REPO} from './changelog.ts';
import {runTagRelease} from './tag.ts';
import {getErrorMessage} from './utils.ts';

function printUsage(): void {
  console.log(
    `Usage: npm run release:tag -- [options]

Creates a git tag on ${GITHUB_REPO} for the latest mirrored release commit.
Pushing the tag triggers the GitHub Actions that create the GitHub Release
and publish to npm and the MCP Registry.

Options:
  --dry-run             Preview the tag without creating it on GitHub.
  -h, --help            Show this help message.`,
  );
}

function main(): number {
  const optionsConfig = {
    'dry-run': {type: 'boolean', default: false},
    help: {type: 'boolean', short: 'h', default: false},
  } satisfies ParseArgsOptionsConfig;

  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      options: optionsConfig,
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    console.error(getErrorMessage(error));
    printUsage();
    return 1;
  }

  if (parsedArgs.values.help) {
    printUsage();
    return 0;
  }

  try {
    const dryRun = parsedArgs.values['dry-run'] === true;
    const result = runTagRelease(dryRun);

    const prefix = dryRun ? '[dry-run] ' : '';
    console.log(`${prefix}Tag for ${GITHUB_REPO}`);
    console.log(`  Tag:           ${result.tagName}`);
    console.log(
      `  Mirror commit: ${result.commit.sha} (${result.commit.subject})`,
    );
    if (result.commit.gitOriginRevId) {
      console.log(`  Origin commit: ${result.commit.gitOriginRevId}`);
    }

    if (dryRun) {
      console.log(
        '\nRe-run without --dry-run to create the tag and trigger release workflows.',
      );
    } else {
      console.log(
        `\nCreated tag ${result.tagName} on ${GITHUB_REPO}.\nMonitor release workflows at: https://github.com/${GITHUB_REPO}/actions`,
      );
    }

    return 0;
  } catch (error) {
    console.error(`Error: ${getErrorMessage(error)}`);
    return 1;
  }
}

process.exitCode = main();
