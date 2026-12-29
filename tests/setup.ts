// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import path from 'node:path';
import {afterEach, it} from 'node:test';
import sinon from 'sinon';

// This module runs for every test file, so it must not import src code. Test
// files that use DevTools import tests/setupDevTools.ts.

// Root-level hooks are inherited by every test in the file, so one hook
// restores all Sinon stubs, spies, and fake timers after each test.
afterEach(() => {
  sinon.restore();
});

const genDir = path.resolve(import.meta.dirname, '..');

// This is run by Node when we execute the tests via the --import flag.
it.snapshot.setResolveSnapshotPath(testPath => {
  if (!testPath) {
    return '';
  }
  // By default the snapshots go into the build directory, but we want them
  // next to the source test file regardless of the GN output directory.
  const relativePath = path.relative(genDir, testPath);
  return path.resolve(`${relativePath}.snapshot`);
});

// The default serializer is JSON.stringify which outputs a very hard to read
// snapshot. So we override it to one that shows new lines literally rather
// than via `\n`.
it.snapshot.setDefaultSnapshotSerializers([String]);
