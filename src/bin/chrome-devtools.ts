#!/usr/bin/env node

// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import process from 'node:process';

import {runCli} from '../daemon/chrome-devtools-cli.js';
import {hideBin} from '../third_party/cli.js';
import {checkForUpdates} from '../utils/check-for-updates.js';

process.title = 'chrome-devtools';

await checkForUpdates(
  'Run `npm install -g chrome-devtools-mcp@latest` and `chrome-devtools start` to update and restart the daemon.',
);

const exitCode = await runCli(hideBin(process.argv));
if (exitCode !== 0) {
  process.exit(exitCode);
}
