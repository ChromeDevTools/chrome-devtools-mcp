/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {glob, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';
import {parseArgs, type ParseArgsOptionsConfig} from 'node:util';

import {writeIsolatedScriptTestOutput} from '../third_party/devtools-frontend/test/conductor/resultsdb.js';

export function resolveProjectPaths(genDirectory: string): {
  buildDir: string;
  projectRoot: string;
} {
  const match = genDirectory.match(/^(.*)[\\/]gen(?:[\\/](.*))?$/);
  if (!match) {
    throw new Error(
      `Expected compiled test runner inside a 'gen' directory, got: ${genDirectory}`,
    );
  }
  const buildDir = match[1];
  const relToCheckout = match[2] ?? '';

  let current = path.dirname(buildDir);
  while (true) {
    const candidate = path.resolve(current, relToCheckout);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return {buildDir, projectRoot: candidate};
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not locate project root for gen directory: ${genDirectory}`,
      );
    }
    current = parent;
  }
}

function resolveDefaultChromePath(
  devtoolsRoot: string,
  targetBuildDir: string,
): string | undefined {
  if (!fs.existsSync(path.join(devtoolsRoot, 'front_end'))) {
    return undefined;
  }
  const platform = os.platform();
  let cftRel: string | undefined;
  if (platform === 'linux') {
    cftRel = path.join('chrome-linux', 'chrome-linux64', 'chrome');
  } else if (platform === 'darwin') {
    const name = os.arch() === 'arm64' ? 'chrome-mac-arm64' : 'chrome-mac-x64';
    cftRel = path.join(
      name,
      name,
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    );
  } else if (platform === 'win32') {
    cftRel = path.join('chrome-win', 'chrome-win64', 'chrome.exe');
  }

  if (cftRel) {
    const cftCandidate = path.join(
      devtoolsRoot,
      'third_party',
      'chrome',
      cftRel,
    );
    if (fs.existsSync(cftCandidate)) {
      return cftCandidate;
    }
  }

  const builtNames: Record<string, string> = {
    linux: 'chrome',
    darwin: path.join('Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    win32: 'chrome.exe',
  };
  const builtName = builtNames[platform];
  if (builtName) {
    const builtCandidate = path.join(targetBuildDir, builtName);
    if (fs.existsSync(builtCandidate)) {
      return builtCandidate;
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const callerCwd = process.cwd();
  const genTestsDir = import.meta.dirname;
  const genDir = path.resolve(genTestsDir, '..');
  const {buildDir, projectRoot} = resolveProjectPaths(genDir);
  const devtoolsRoot = path.resolve(projectRoot, '..');

  const ownOptions = {
    retry: {
      type: 'boolean',
      default: false,
    },
    'isolated-script-test-output': {
      type: 'string',
    },
  } satisfies ParseArgsOptionsConfig;

  const {
    values,
    positionals: userArgs,
    tokens,
  } = parseArgs({
    options: ownOptions,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });

  const shouldRetry = values.retry === true;
  const isolatedScriptTestOutput =
    typeof values['isolated-script-test-output'] === 'string'
      ? path.resolve(callerCwd, values['isolated-script-test-output'])
      : undefined;

  const flags = tokens
    .filter(token => token.kind === 'option' && !(token.name in ownOptions))
    .map(token =>
      token.kind === 'option' && token.value !== undefined
        ? `${token.rawName}=${token.value}`
        : token.kind === 'option'
          ? token.rawName
          : '',
    )
    .filter(Boolean);

  const relGenDir = path.relative(projectRoot, genDir).replaceAll('\\', '/');
  const relGenTestsDir = `${relGenDir}/tests`;

  const files: string[] = [];

  if (userArgs.length > 0) {
    for (const arg of userArgs) {
      let testPath = arg.replaceAll('\\', '/');
      if (path.isAbsolute(arg)) {
        const relToProject = path
          .relative(projectRoot, arg)
          .replaceAll('\\', '/');
        const relToGen = path.relative(genDir, arg).replaceAll('\\', '/');
        if (!relToGen.startsWith('..')) {
          testPath = relToGen;
        } else if (!relToProject.startsWith('..')) {
          testPath = relToProject;
        }
      } else if (testPath.startsWith('for_agents/')) {
        testPath = testPath.slice('for_agents/'.length);
      }

      if (testPath.endsWith('.ts')) {
        testPath = testPath.replace(/\.ts$/, '.js');
      }
      if (testPath === 'tests' || testPath === 'tests/') {
        files.push(`${relGenTestsDir}/**/*.test.js`);
        continue;
      }
      if (!testPath.startsWith(`${relGenDir}/`)) {
        testPath = path.posix.join(relGenDir, testPath);
      }
      files.push(testPath);
    }
  } else if (flags.includes('--test-only')) {
    for await (const tsFile of glob('tests/**/*.test.ts', {cwd: projectRoot})) {
      const content = await readFile(path.join(projectRoot, tsFile), 'utf8');
      if (content.includes('.only(')) {
        files.push(
          path.posix.join(
            relGenDir,
            tsFile.replaceAll('\\', '/').replace(/\.ts$/, '.js'),
          ),
        );
      }
    }
    if (files.length === 0) {
      console.warn('no files contain .only');
      process.exit(0);
    }
  } else {
    files.push(`${relGenTestsDir}/**/*.test.js`);
  }

  // Node runs `availableParallelism() - 1` test files at a time by default, so
  // a 2-core CI runner runs one file at a time. Most test files wait on Chrome
  // and child processes, so a second file uses the idle CPU. On Windows CI/LUCI
  // bots, keep concurrency at 1 to avoid browser contention.
  if (!flags.some(flag => flag.startsWith('--test-concurrency'))) {
    const defaultConcurrency =
      process.platform === 'win32'
        ? 1
        : Math.max(2, os.availableParallelism() - 1);
    flags.push(`--test-concurrency=${defaultConcurrency}`);
  }

  const useResultSinkReporter = Boolean(
    process.env['LUCI_CONTEXT'] || isolatedScriptTestOutput,
  );
  const reporter = useResultSinkReporter
    ? pathToFileURL(path.join(genTestsDir, 'resultsink-reporter.js')).href
    : (process.env['NODE_TEST_REPORTER'] ?? process.env['CI'])
      ? 'spec'
      : 'dot';

  const nodeArgs = [
    '--import',
    pathToFileURL(path.join(genTestsDir, 'setup.js')).href,
    '--no-warnings=ExperimentalWarning',
    '--test-reporter',
    reporter,
    '--test-force-exit',
    '--test',
    '--test-timeout=120000',
    ...flags,
    ...files,
  ];

  const defaultChromeExecutable =
    process.env['PUPPETEER_EXECUTABLE_PATH'] ??
    resolveDefaultChromePath(devtoolsRoot, buildDir);

  async function runTests(attempt: number): Promise<number | null> {
    if (attempt > 1) {
      process.stdout.write(`\nRun attempt ${attempt}...\n\n`);
    }
    return await new Promise(resolve => {
      const child = spawn(process.execPath, nodeArgs, {
        cwd: projectRoot,
        stdio: 'inherit',
        env: {
          ...process.env,
          ...(defaultChromeExecutable
            ? {PUPPETEER_EXECUTABLE_PATH: defaultChromeExecutable}
            : {}),
          CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: 'true',
          CHROME_DEVTOOLS_MCP_CRASH_ON_UNCAUGHT: 'true',
          CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: 'true',
          CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY: 'true',
          ...(isolatedScriptTestOutput
            ? {ISOLATED_SCRIPT_TEST_OUTPUT: isolatedScriptTestOutput}
            : {}),
          ...(process.env['RUNNER_DEBUG'] === '1'
            ? {NODE_DEBUG: 'puppeteer:*'}
            : {}),
        },
      });

      child.on('close', code => {
        resolve(code);
      });
    });
  }

  const maxAttempts = shouldRetry ? 3 : 1;
  let exitCode: number | null = 1;

  for (let i = 1; i <= maxAttempts; i++) {
    if (isolatedScriptTestOutput) {
      fs.rmSync(isolatedScriptTestOutput, {force: true});
    }
    exitCode = await runTests(i);
    if (exitCode === 0) {
      break;
    }
  }

  if (isolatedScriptTestOutput && !fs.existsSync(isolatedScriptTestOutput)) {
    writeIsolatedScriptTestOutput(isolatedScriptTestOutput, {
      numFailures: exitCode === 0 ? 0 : 1,
      interrupted: exitCode !== 0,
    });
  }

  process.exit(exitCode ?? 1);
}

// Fall back to argv comparison on Node <22.18 where import.meta.main is
// undefined.
const isMain =
  import.meta.main ??
  (process.argv[1] !== undefined &&
    path.resolve(process.argv[1]) === import.meta.filename);

if (isMain) {
  await main();
}
