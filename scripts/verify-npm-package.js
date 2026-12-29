// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {execSync} from 'node:child_process';

// Checks that the select build files are present using `npm pack --dry-run`.
function verifyPackageContents() {
  try {
    const output = execSync('npm pack --dry-run --json --silent', {
      encoding: 'utf8',
    });
    // skip non-JSON output from prepare.
    const jsonStart = output.search(/[{[]/);
    const data = JSON.parse(output.substring(jsonStart));
    const pkgData = Array.isArray(data) ? data[0] : data['chrome-devtools-mcp'];
    const files = pkgData.files.map(f => f.path);
    // Check some important files.
    const requiredPaths = [
      'out/Default/gen/src/index.js',
      'out/Default/gen/src/bin/chrome-devtools-mcp.js',
      'out/Default/gen/src/bin/chrome-devtools.js',
      'out/Default/gen/src/third_party/index.js',
      'out/Default/gen/src/third_party/browser.js',
      'out/Default/gen/src/third_party/cli.js',
      'out/Default/gen/src/third_party/devtools-formatter-worker.js',
      'out/Default/gen/src/third_party/devtools-heap-snapshot-worker.js',
      'out/Default/gen/src/third_party/lighthouse-devtools-mcp-bundle.js',
      'out/Default/gen/src/third_party/THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/browser.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/cli.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/devtools-formatter-worker.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/devtools-heap-snapshot-worker.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/index.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/notices/lighthouse-devtools-mcp-bundle.js.THIRD_PARTY_NOTICES',
      'out/Default/gen/src/third_party/issue-descriptions/',
    ];
    for (const requiredPath of requiredPaths) {
      const hasBuildFolder = files.some(path => path.startsWith(requiredPath));
      if (!hasBuildFolder) {
        console.error(
          `Assertion Failed: "${requiredPath}" not found in tarball.`,
        );
        process.exit(1);
      }
    }
    const forbiddenSuffixes = [
      '.d.ts',
      '.js.map',
      '.tsbuildinfo',
      '-tsconfig.json',
      '-tsconfig.ref.json',
      '.meta.json',
      '.stamp',
      '.d',
      '.test.js',
      '.snapshot',
    ];
    for (const file of files) {
      if (forbiddenSuffixes.some(suffix => file.endsWith(suffix))) {
        console.error(
          `Assertion Failed: build artifact "${file}" should not be in tarball.`,
        );
        process.exit(1);
      }
    }
    console.log(
      `npm pack --dry-run contained ${JSON.stringify(requiredPaths)}`,
    );
  } catch (err) {
    console.error('failed to parse npm pack output', err);
    process.exit(1);
  }
}

verifyPackageContents();
