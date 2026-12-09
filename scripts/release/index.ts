// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import path from 'node:path';
import process from 'node:process';
import {parseArgs, type ParseArgsOptionsConfig} from 'node:util';

import {z} from 'zod';

import {runRelease} from './release.ts';
import {getErrorMessage} from './utils.ts';

const ReleaseBumpSchema = z.enum(['major', 'minor', 'patch']);

function printUsage(): void {
  console.log(
    `Usage: npm run release -- <major|minor|patch> [options]

Prepares a local release CL for chrome-devtools-mcp (for_agents/), updating all
files configured in release-please-config.json, package.json, package-lock.json,
and CHANGELOG.md.

Arguments:
  <major|minor|patch>   Required semver bump type.

Options:
  --dry-run             Preview changes without writing files.
  -h, --help            Show this help message.`,
  );
}

async function main(): Promise<number> {
  const optionsConfig = {
    'dry-run': {type: 'boolean', default: false},
    help: {type: 'boolean', short: 'h', default: false},
  } satisfies ParseArgsOptionsConfig;

  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      options: optionsConfig,
      allowPositionals: true,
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

  if (parsedArgs.positionals.length !== 1) {
    console.error(
      'Error: You must specify exactly one semver bump type: major, minor, or patch.',
    );
    printUsage();
    return 1;
  }

  const parsedBump = ReleaseBumpSchema.safeParse(
    parsedArgs.positionals[0].trim().toLowerCase(),
  );
  if (!parsedBump.success) {
    console.error(
      `Error: Invalid release bump '${parsedArgs.positionals[0]}'. Expected one of: major, minor, patch.`,
    );
    printUsage();
    return 1;
  }

  try {
    const bump = parsedBump.data;
    const projectRoot = path.resolve(import.meta.dirname, '../..');
    const dryRun = parsedArgs.values['dry-run'] === true;

    const result = await runRelease({
      bump,
      projectRoot,
      dryRun,
    });

    console.log(
      `${dryRun ? '[dry-run] ' : ''}Release ${result.previousVersion} -> ${result.nextVersion}`,
    );
    if (result.baseCommit) {
      console.log(`Changelog base commit: ${result.baseCommit.slice(0, 10)}`);
    } else {
      console.warn(
        'Warning: Could not find a previous commit updating package.json version; changelog has no commit entries.',
      );
    }

    console.log(
      `\n${dryRun ? 'Would update' : 'Updated'} ${result.updatedFiles.length} files:`,
    );
    for (const file of result.updatedFiles) {
      console.log(`  - ${file}`);
    }

    console.log('\nGenerated changelog entry:\n');
    console.log(result.changelogSection.trimEnd());

    console.log(
      `\nSuggested CL description:\n  ${result.commitTitle}\n\n  Bug: none\n  Skip-Node-Modules-Check: version bump only`,
    );
    if (!dryRun) {
      console.log(
        '\nNext steps:\n  1. Review CHANGELOG.md and git diff.\n  2. Run `npm run test` and `npm run check-format`.\n  3. Commit and upload the CL via `git cl upload`.\n  4. Once landed and mirrored by Copybara, run `npm run release:tag -- --dry-run` and then `npm run release:tag`.',
      );
    }
    return 0;
  } catch (error) {
    console.error(`Error: ${getErrorMessage(error)}`);
    return 1;
  }
}

process.exitCode = await main();
