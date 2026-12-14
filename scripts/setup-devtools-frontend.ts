// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {execFileSync, type ExecFileSyncOptions} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {parseArgs} from 'node:util';

const DEVTOOLS_FRONTEND_REPO =
  'https://chromium.googlesource.com/devtools/devtools-frontend';
const DEPOT_TOOLS_REPO =
  'https://chromium.googlesource.com/chromium/tools/depot_tools.git';

export function parseOriginRevision(trailerOutput: string): string {
  const lines = trailerOutput
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const rev = lines.at(-1) ?? '';
  return /^[0-9a-f]{40}$/.test(rev) ? rev : 'main';
}

export function resolveOriginRevision(mirrorDir: string): string {
  try {
    const output = execFileSync(
      'git',
      [
        '-C',
        mirrorDir,
        'log',
        '-1',
        '--format=%(trailers:key=GitOrigin-RevId,valueonly)',
      ],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']},
    );
    return parseOriginRevision(output);
  } catch {
    return 'main';
  }
}

export function generateGclientConfig(solutionName: string): string {
  const escapedName = JSON.stringify(solutionName);
  const escapedDepotToolsDep = JSON.stringify(
    `${solutionName}/third_party/depot_tools`,
  );
  return [
    'solutions = [',
    '  {',
    `    "name": ${escapedName},`,
    '    "url": None,',
    '    "deps_file": "DEPS",',
    '    "managed": False,',
    '    "custom_deps": {',
    `      ${escapedDepotToolsDep}: None,`,
    '    },',
    '  },',
    ']',
    '',
  ].join('\n');
}

export function getGnBinaryRelativePath(platform: NodeJS.Platform): string {
  if (platform === 'linux') {
    return path.join('buildtools', 'linux64', 'gn');
  }
  if (platform === 'darwin') {
    return path.join('buildtools', 'mac', 'gn');
  }
  if (platform === 'win32') {
    return path.join('buildtools', 'win', 'gn.exe');
  }
  throw new Error(`Unsupported platform for GN build: ${platform}`);
}

export function getNinjaBinaryRelativePath(platform: NodeJS.Platform): string {
  const executable = platform === 'win32' ? 'ninja.exe' : 'ninja';
  return path.join('third_party', 'ninja', executable);
}

export function prependEnvPath(
  env: NodeJS.ProcessEnv,
  name: string,
  entry: string,
  delimiter = path.delimiter,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {...env};
  const existingKey =
    Object.keys(result).find(key => key.toLowerCase() === name.toLowerCase()) ??
    name;
  const existingValue = result[existingKey];
  result[existingKey] = existingValue
    ? `${entry}${delimiter}${existingValue}`
    : entry;
  return result;
}

function run(
  command: string,
  args: string[],
  options: ExecFileSyncOptions = {},
): void {
  execFileSync(command, args, {
    stdio: 'inherit',
    ...options,
  });
}

function runDepotTool(
  tool: string,
  args: string[],
  options: ExecFileSyncOptions = {},
): void {
  if (process.platform === 'win32') {
    run('cmd.exe', ['/d', '/c', `${tool}.bat`, ...args], options);
    return;
  }
  run(tool, args, options);
}

function checkoutDevToolsFrontend(destDir: string, rev: string): void {
  if (!fs.existsSync(path.join(destDir, '.git'))) {
    fs.mkdirSync(destDir, {recursive: true});
    run('git', ['-C', destDir, 'init']);
    run('git', [
      '-C',
      destDir,
      'remote',
      'add',
      'origin',
      DEVTOOLS_FRONTEND_REPO,
    ]);
  }
  if (process.platform === 'win32') {
    run('git', ['-C', destDir, 'config', 'core.longpaths', 'true']);
  }
  run('git', ['-C', destDir, 'fetch', '--depth=1', 'origin', rev]);
  run('git', ['-C', destDir, 'checkout', '--force', 'FETCH_HEAD']);
}

function syncDevToolsFrontend(destDir: string, depotToolsDir: string): void {
  if (!fs.existsSync(depotToolsDir)) {
    run('git', ['clone', DEPOT_TOOLS_REPO, depotToolsDir]);
  }

  const gclientDir = path.dirname(destDir);
  const solutionName = path.basename(destDir);
  fs.writeFileSync(
    path.join(gclientDir, '.gclient'),
    generateGclientConfig(solutionName),
    'utf8',
  );

  const env = prependEnvPath(
    {
      ...process.env,
      ...(process.platform === 'win32'
        ? {
            DEPOT_TOOLS_WIN_TOOLCHAIN:
              process.env['DEPOT_TOOLS_WIN_TOOLCHAIN'] ?? '0',
          }
        : {}),
    },
    'PATH',
    depotToolsDir,
  );

  runDepotTool('gclient', ['sync', '--nohooks'], {
    cwd: destDir,
    env,
  });

  const lastchangeEnv = prependEnvPath(env, 'PYTHONPATH', depotToolsDir);
  runDepotTool(
    'vpython3',
    ['build/util/lastchange.py', '-o', 'build/util/LASTCHANGE'],
    {
      cwd: destDir,
      env: lastchangeEnv,
    },
  );
  runDepotTool('vpython3', ['scripts/deps/ensure_node_modules.py'], {
    cwd: destDir,
    env,
  });
}

export function buildGnGenArgs(outDir: string, gnArgs?: string): string[] {
  const args = ['gen', outDir];
  if (gnArgs) {
    args.push(`--args=${gnArgs}`);
  }
  return args;
}

function buildForAgents(
  destDir: string,
  outDir: string,
  gnArgs?: string,
): void {
  const gnBin = path.join(destDir, getGnBinaryRelativePath(process.platform));
  const ninjaBin = path.join(
    destDir,
    getNinjaBinaryRelativePath(process.platform),
  );
  const existingNodeOptions = process.env['NODE_OPTIONS'] ?? '';
  const nodeOptions = existingNodeOptions.includes('--max_old_space_size')
    ? existingNodeOptions
    : `${existingNodeOptions} --max_old_space_size=4096`.trim();
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: nodeOptions,
  };

  run(gnBin, buildGnGenArgs(outDir, gnArgs), {
    cwd: destDir,
    env: buildEnv,
  });
  run(ninjaBin, ['-C', outDir, 'for_agents'], {
    cwd: destDir,
    env: buildEnv,
  });
}

function main(): void {
  const {values} = parseArgs({
    options: {
      mirror: {type: 'string'},
      dest: {type: 'string'},
      'depot-tools': {type: 'string'},
      rev: {type: 'string'},
      'out-dir': {type: 'string'},
      'gn-args': {type: 'string'},
      'skip-build': {type: 'boolean', default: false},
    },
  });

  const mirrorDir = path.resolve(
    values.mirror ?? path.resolve(import.meta.dirname, '..'),
  );
  const destDir = path.resolve(values.dest ?? 'devtools-frontend');
  const depotToolsDir = path.resolve(
    values['depot-tools'] ??
      path.join(process.env['RUNNER_TEMP'] || os.tmpdir(), 'depot_tools'),
  );
  const outDir = values['out-dir'] ?? path.join('out', 'Default');
  const rev = values.rev ?? resolveOriginRevision(mirrorDir);

  console.log(`Resolved devtools-frontend revision: ${rev}`);
  checkoutDevToolsFrontend(destDir, rev);
  syncDevToolsFrontend(destDir, depotToolsDir);

  if (!values['skip-build']) {
    buildForAgents(destDir, outDir, values['gn-args']);
  }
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
