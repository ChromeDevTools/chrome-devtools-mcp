// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {parseArgs} from 'node:util';

export interface StageNpmPackageOptions {
  devtoolsDir: string;
  outDir: string;
  destDir: string;
}

export function stageNpmPackage(options: StageNpmPackageOptions): string {
  const sourceSrcDir = path.join(
    options.devtoolsDir,
    options.outDir,
    'gen',
    'for_agents',
    'src',
  );
  if (!fs.existsSync(sourceSrcDir)) {
    throw new Error(
      `Built for_agents output not found at ${sourceSrcDir}. ` +
        'Run the GN build first.',
    );
  }

  const destSrcDir = path.join(options.destDir, 'out', 'Default', 'gen', 'src');
  fs.rmSync(destSrcDir, {recursive: true, force: true});
  fs.mkdirSync(path.dirname(destSrcDir), {recursive: true});
  fs.cpSync(sourceSrcDir, destSrcDir, {recursive: true});
  return destSrcDir;
}

function main(): void {
  const {values} = parseArgs({
    options: {
      'devtools-dir': {type: 'string'},
      'out-dir': {type: 'string'},
      dest: {type: 'string'},
    },
  });

  const forAgentsDir = path.resolve(import.meta.dirname, '..');
  const devtoolsDir = path.resolve(
    values['devtools-dir'] ?? path.resolve(forAgentsDir, '..'),
  );
  const outDir = values['out-dir'] ?? path.join('out', 'Default');
  const destDir = path.resolve(values.dest ?? forAgentsDir);

  const stagedDir = stageNpmPackage({devtoolsDir, outDir, destDir});
  console.log(`Staged npm package build output to ${stagedDir}`);
}

// Fall back to argv comparison on Node <22.18 where import.meta.main is
// undefined.
const isMain =
  import.meta.main ??
  (process.argv[1] !== undefined &&
    path.resolve(process.argv[1]) === import.meta.filename);

if (isMain) {
  main();
}
