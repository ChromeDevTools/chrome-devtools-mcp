// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {parseArgs, type ParseArgsOptionsConfig} from 'node:util';

import {
  extractChangelogSection,
  formatTagName,
  TAG_PREFIX,
} from './changelog.ts';
import {getErrorMessage, parsePackageVersion} from './utils.ts';

function main(): number {
  const optionsConfig = {
    tag: {type: 'string'},
    out: {type: 'string'},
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
    return 1;
  }

  try {
    const projectRoot = path.resolve(import.meta.dirname, '../..');
    const tag =
      typeof parsedArgs.values.tag === 'string'
        ? parsedArgs.values.tag.trim()
        : undefined;
    const outPath =
      typeof parsedArgs.values.out === 'string'
        ? parsedArgs.values.out.trim()
        : undefined;

    const version = parsePackageVersion(
      fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
    );
    if (tag !== undefined) {
      if (!tag.startsWith(TAG_PREFIX)) {
        throw new Error(
          `Invalid tag '${tag}'. Expected tag starting with '${TAG_PREFIX}'.`,
        );
      }
      const expectedTag = formatTagName(version);
      if (tag !== expectedTag) {
        throw new Error(
          `Tag '${tag}' does not match package.json version '${version}' (expected '${expectedTag}').`,
        );
      }
    }

    const changelog = fs.readFileSync(
      path.join(projectRoot, 'CHANGELOG.md'),
      'utf8',
    );
    const notes = extractChangelogSection(changelog, version);
    if (outPath) {
      fs.writeFileSync(outPath, `${notes}\n`, 'utf8');
    } else {
      process.stdout.write(`${notes}\n`);
    }
    return 0;
  } catch (error) {
    console.error(`Error: ${getErrorMessage(error)}`);
    return 1;
  }
}

process.exitCode = main();
