// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {cpSync, writeFileSync} from 'node:fs';

const [srcDir, destDir, stampFile] = process.argv.slice(2);
if (!srcDir || !destDir || !stampFile) {
  throw new Error(
    'Usage: node copy-issue-descriptions.ts <srcDir> <destDir> <stampFile>',
  );
}

cpSync(srcDir, destDir, {recursive: true});
writeFileSync(stampFile, '');
