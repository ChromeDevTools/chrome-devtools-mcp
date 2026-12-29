// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';
import {parseArgs, type ParseArgsOptionsConfig} from 'node:util';

import {SHELL_META_REPLACEMENTS} from '../../front_end/testing/TestIdGeneration.js';
import {platform} from '../../test/conductor/platform.js';
import {writeIsolatedScriptTestOutput} from '../../test/conductor/resultsdb.js';
import {shardFilter} from '../../test/conductor/sharding.js';
import {
  type Expectation,
  getSkippedTestNames,
  loadExpectationsFile,
  type Platform,
} from '../../test/conductor/test_expectations_matcher.js';

const TEST_ID_REGEX = /^(.*?\.[tj]s):(.*)$/;
const GLOB_CHAR_REGEX = /[*?[\]{}]/;
const REGEXP_SPECIAL_CHARS_REGEX = /[.+?^${}()|[\]\\]/g;
const ESCAPED_TOKEN_TO_PATTERN = new Map<string, string>(
  Object.entries(SHELL_META_REPLACEMENTS).map(([char, token]) => {
    const escapedChar = char.replace(REGEXP_SPECIAL_CHARS_REGEX, '\\$&');
    return [token, `(?:${escapedChar}|${token})`];
  }),
);
const CASE_NAME_TOKEN_REGEX = new RegExp(
  `${[...ESCAPED_TOKEN_TO_PATTERN.keys()].join('|')}|_`,
  'g',
);

export interface ParsedTestIdToken {
  negated: boolean;
  filePattern: string;
  caseName?: string;
}

export interface ShardConfig {
  shardIndex: number;
  totalShards: number;
}

export interface TestSelectionOptions {
  allTests: string[];
  userArgs: string[];
  filterTokens: string[];
  skippedTestNames?: string[];
  shardConfig: ShardConfig;
  sourcePathPrefix: string;
  projectRoot: string;
  genDir: string;
  relGenDir: string;
}

export interface TestSelectionResult {
  files: string[];
  matchedBeforeSharding: number;
  matchedBeforeExclusions: number;
  namePatterns: string[];
  skipPatterns: string[];
}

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

export function loadTestManifest(testsTxtPath: string): string[] {
  if (!fs.existsSync(testsTxtPath)) {
    throw new Error(
      `Missing GN test manifest at ${testsTxtPath}. Run 'npm run build' first.`,
    );
  }
  const tests = new Set<string>();
  for (const rawLine of fs.readFileSync(testsTxtPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim().replaceAll('\\', '/');
    if (line) {
      tests.add(line);
    }
  }
  return [...tests];
}

export function normalizeTestPattern(
  rawPattern: string,
  options: {projectRoot: string; genDir: string; relGenDir: string},
): string {
  let normalized = rawPattern.replaceAll('\\', '/');
  if (path.isAbsolute(rawPattern)) {
    const relToGen = path
      .relative(options.genDir, rawPattern)
      .replaceAll('\\', '/');
    const relToProject = path
      .relative(options.projectRoot, rawPattern)
      .replaceAll('\\', '/');
    if (!relToGen.startsWith('..')) {
      normalized = relToGen;
    } else if (!relToProject.startsWith('..')) {
      normalized = relToProject;
    }
  }
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (normalized.startsWith('for_agents/')) {
    normalized = normalized.slice('for_agents/'.length);
  }
  if (options.relGenDir && normalized.startsWith(`${options.relGenDir}/`)) {
    normalized = normalized.slice(options.relGenDir.length + 1);
  }
  if (normalized.endsWith('.ts')) {
    normalized = normalized.replace(/\.ts$/, '.js');
  }
  return normalized;
}

export function matchesTestPattern(
  relToGen: string,
  normalizedPattern: string,
): boolean {
  if (normalizedPattern === '*') {
    return true;
  }
  const relToTests = relToGen.startsWith('tests/')
    ? relToGen.slice('tests/'.length)
    : undefined;
  if (GLOB_CHAR_REGEX.test(normalizedPattern)) {
    return (
      path.posix.matchesGlob(relToGen, normalizedPattern) ||
      (relToTests !== undefined &&
        path.posix.matchesGlob(relToTests, normalizedPattern))
    );
  }
  if (normalizedPattern.endsWith('/')) {
    return (
      relToGen.startsWith(normalizedPattern) ||
      (relToTests !== undefined && relToTests.startsWith(normalizedPattern))
    );
  }
  return (
    relToGen === normalizedPattern ||
    relToGen.startsWith(`${normalizedPattern}/`) ||
    (relToTests !== undefined &&
      (relToTests === normalizedPattern ||
        relToTests.startsWith(`${normalizedPattern}/`)))
  );
}

export function parseFilterTokens(
  filterArgs: string[],
  filterFiles: string[],
  callerCwd: string,
): string[] {
  const tokens: string[] = [];
  for (const filterArg of filterArgs) {
    for (const token of filterArg.split('::')) {
      const trimmed = token.trim();
      if (trimmed) {
        tokens.push(trimmed);
      }
    }
  }
  for (const filterFile of filterFiles) {
    const content = fs.readFileSync(
      path.resolve(callerCwd, filterFile),
      'utf8',
    );
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.split('#')[0].trim();
      if (!line) {
        continue;
      }
      for (const token of line.split('::')) {
        const trimmed = token.trim();
        if (trimmed) {
          tokens.push(trimmed);
        }
      }
    }
  }
  return tokens;
}

export function parseTestIdToken(token: string): ParsedTestIdToken {
  const negated = token.startsWith('-');
  const body = negated ? token.slice(1) : token;
  const match = body.match(TEST_ID_REGEX);
  if (match) {
    const rawCase = match[2];
    const caseName = rawCase === '' || rawCase === '*' ? undefined : rawCase;
    return {
      negated,
      filePattern: match[1],
      caseName,
    };
  }
  return {
    negated,
    filePattern: body,
  };
}

export function caseNameToPattern(caseName: string): string {
  const cleaned = caseName.endsWith(':*') ? caseName.slice(0, -2) : caseName;
  const alternatives = new Set<string>();
  const addAlternative = (candidate: string): void => {
    if (!candidate) {
      return;
    }
    const escaped = candidate
      .replace(REGEXP_SPECIAL_CHARS_REGEX, '\\$&')
      .replaceAll('/', '\\/')
      .replaceAll('*', '.*')
      .replace(
        CASE_NAME_TOKEN_REGEX,
        match => ESCAPED_TOKEN_TO_PATTERN.get(match) ?? '(?:\\s+|[_:])',
      );
    alternatives.add(escaped);
  };

  addAlternative(cleaned);
  let colonIdx = cleaned.indexOf(':');
  while (colonIdx !== -1) {
    addAlternative(cleaned.slice(colonIdx + 1));
    colonIdx = cleaned.indexOf(':', colonIdx + 1);
  }

  const list = [...alternatives];
  if (list.length === 1) {
    return `/^${list[0]}$/i`;
  }
  return `/^(?:${list.join('|')})$/i`;
}

export function parseShardConfig(env: NodeJS.ProcessEnv): ShardConfig {
  const rawTotal = env['GTEST_TOTAL_SHARDS'];
  const rawIndex = env['GTEST_SHARD_INDEX'];
  if (
    (rawTotal === undefined || rawTotal === '') &&
    (rawIndex === undefined || rawIndex === '')
  ) {
    return {shardIndex: 0, totalShards: 1};
  }

  const totalStr = rawTotal ?? '1';
  if (!/^\d+$/.test(totalStr)) {
    throw new Error(
      `Invalid GTEST_TOTAL_SHARDS value '${totalStr}': expected a positive integer`,
    );
  }
  const totalShards = Number.parseInt(totalStr, 10);
  if (totalShards < 1) {
    throw new Error(
      `Invalid GTEST_TOTAL_SHARDS value '${totalStr}': expected >= 1`,
    );
  }

  const indexStr = rawIndex ?? '0';
  if (!/^\d+$/.test(indexStr)) {
    throw new Error(
      `Invalid GTEST_SHARD_INDEX value '${indexStr}': expected a non-negative integer`,
    );
  }
  const shardIndex = Number.parseInt(indexStr, 10);
  if (shardIndex >= totalShards) {
    throw new Error(
      `Invalid GTEST_SHARD_INDEX value '${indexStr}': must be < GTEST_TOTAL_SHARDS (${totalShards})`,
    );
  }

  return {shardIndex, totalShards};
}

function isSuiteTestName(name: string, sourcePathPrefix: string): boolean {
  return (
    name.startsWith(`${sourcePathPrefix}tests/`) ||
    name.startsWith(`${sourcePathPrefix}src/`)
  );
}

export function resolveTestSelection(
  options: TestSelectionOptions,
): TestSelectionResult {
  const normalizeOpts = {
    projectRoot: options.projectRoot,
    genDir: options.genDir,
    relGenDir: options.relGenDir,
  };

  const parsedFilters = options.filterTokens
    .map(parseTestIdToken)
    .filter(token => token.filePattern.length > 0);
  const positiveFilters = parsedFilters.filter(token => !token.negated);
  const negativeFilters = parsedFilters.filter(token => token.negated);

  let selected = [...options.allTests];

  if (options.userArgs.length > 0) {
    const normalizedUserArgs = options.userArgs.map(arg =>
      normalizeTestPattern(arg, normalizeOpts),
    );
    selected = selected.filter(relToGen =>
      normalizedUserArgs.some(pattern => matchesTestPattern(relToGen, pattern)),
    );
  }

  if (positiveFilters.length > 0) {
    const normalizedPositiveFiles = positiveFilters.map(filter =>
      normalizeTestPattern(filter.filePattern, normalizeOpts),
    );
    selected = selected.filter(relToGen =>
      normalizedPositiveFiles.some(pattern =>
        matchesTestPattern(relToGen, pattern),
      ),
    );
  }

  const matchedBeforeExclusions = selected.length;

  const parsedSkipped = (options.skippedTestNames ?? [])
    .filter(name => isSuiteTestName(name, options.sourcePathPrefix))
    .map(name => parseTestIdToken(`-${name}`))
    .filter(token => token.filePattern.length > 0);

  const fileLevelNegatives = [...negativeFilters, ...parsedSkipped]
    .filter(filter => filter.caseName === undefined)
    .map(filter => normalizeTestPattern(filter.filePattern, normalizeOpts));
  if (fileLevelNegatives.length > 0) {
    selected = selected.filter(
      relToGen =>
        !fileLevelNegatives.some(pattern =>
          matchesTestPattern(relToGen, pattern),
        ),
    );
  }

  const matchedBeforeSharding = selected.length;

  if (options.shardConfig.totalShards > 1) {
    selected = selected.filter(relToGen => {
      const repoRelPath = `${options.sourcePathPrefix}${relToGen}`;
      return shardFilter(
        {
          shardCount: options.shardConfig.totalShards,
          shardNumber: options.shardConfig.shardIndex + 1,
          shardBias: 0,
        },
        repoRelPath,
      );
    });
  }

  const namePatterns: string[] = [];
  if (
    positiveFilters.length > 0 &&
    positiveFilters.every(filter => filter.caseName !== undefined)
  ) {
    for (const filter of positiveFilters) {
      if (filter.caseName !== undefined) {
        namePatterns.push(caseNameToPattern(filter.caseName));
      }
    }
  }

  const skipPatterns: string[] = [];
  for (const filter of negativeFilters) {
    if (filter.caseName !== undefined) {
      skipPatterns.push(caseNameToPattern(filter.caseName));
    }
  }
  for (const skipped of parsedSkipped) {
    if (skipped.caseName === undefined) {
      continue;
    }
    const normalizedSkippedFile = normalizeTestPattern(
      skipped.filePattern,
      normalizeOpts,
    );
    if (
      selected.some(relToGen =>
        matchesTestPattern(relToGen, normalizedSkippedFile),
      )
    ) {
      skipPatterns.push(caseNameToPattern(skipped.caseName));
    }
  }

  return {
    files: selected.map(relToGen => `${options.relGenDir}/${relToGen}`),
    matchedBeforeSharding,
    matchedBeforeExclusions,
    namePatterns,
    skipPatterns,
  };
}

export function resolveDefaultChromePath(
  devtoolsRoot: string,
  targetBuildDir: string,
): string | undefined {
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

export function parseNonNegativeInt(
  name: string,
  raw: string | boolean | Array<string | boolean> | undefined,
  fallback: number,
): number {
  if (typeof raw !== 'string') {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `Invalid --${name} value '${raw}': expected a non-negative integer`,
    );
  }
  return Number.parseInt(raw, 10);
}

// Parses the option in `names` that comes last on the command line. An option
// can have a second name, e.g. the one that Chromium's test infrastructure
// uses for it.
function parseNonNegativeIntOption(
  optionTokens: ReadonlyArray<{name: string; value: string | undefined}>,
  names: string[],
  fallback: number,
): number {
  const last = optionTokens.findLast(token => names.includes(token.name));
  return last ? parseNonNegativeInt(last.name, last.value, fallback) : fallback;
}

export interface ExecuteTestRunsOptions {
  repeat: number;
  retries: number;
  isolatedScriptTestOutput?: string;
  runTests: (attempt: number) => Promise<number | null>;
  log?: (message: string) => void;
}

export async function executeTestRuns(
  options: ExecuteTestRunsOptions,
): Promise<number | null> {
  const {
    repeat,
    retries,
    isolatedScriptTestOutput,
    runTests,
    log = msg => process.stdout.write(msg),
  } = options;
  const maxAttempts = 1 + retries;
  let exitCode: number | null = 0;
  let lastIterationExitCode: number | null = 0;

  for (let iteration = 1; iteration <= repeat; iteration++) {
    if (repeat > 1) {
      log(`\nRepeat ${iteration}/${repeat}...\n`);
    }
    let iterationExitCode: number | null = 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (isolatedScriptTestOutput) {
        fs.rmSync(isolatedScriptTestOutput, {force: true});
      }
      iterationExitCode = await runTests(attempt);
      if (iterationExitCode === 0) {
        break;
      }
    }
    lastIterationExitCode = iterationExitCode;
    if (iterationExitCode !== 0) {
      exitCode = iterationExitCode;
    }
  }

  if (isolatedScriptTestOutput) {
    if (!fs.existsSync(isolatedScriptTestOutput)) {
      writeIsolatedScriptTestOutput(isolatedScriptTestOutput, {
        numFailures: exitCode === 0 ? 0 : 1,
        interrupted: exitCode !== 0,
      });
    } else if (exitCode !== 0 && lastIterationExitCode === 0) {
      writeIsolatedScriptTestOutput(isolatedScriptTestOutput, {
        numFailures: 1,
        interrupted: false,
      });
    }
  }

  return exitCode;
}

export function hasActiveExpectations(
  expectations: readonly Expectation[],
  currentPlatform: Platform,
  sourcePathPrefix: string,
): boolean {
  return expectations.some(entry => {
    if (!entry.testName || !isSuiteTestName(entry.testName, sourcePathPrefix)) {
      return false;
    }
    if (
      entry.platforms &&
      entry.platforms.length > 0 &&
      !entry.platforms.includes(currentPlatform)
    ) {
      return false;
    }
    if (!entry.results || entry.results.length === 0) {
      return false;
    }
    return entry.results.some(result => result !== 'Skip');
  });
}

export function reconcileExitCode(
  childExitCode: number | null,
  outcomePath?: string,
): number | null {
  if (!outcomePath || childExitCode === null) {
    return childExitCode;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(outcomePath, 'utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'num_failures_by_type' in parsed &&
      typeof parsed.num_failures_by_type === 'object' &&
      parsed.num_failures_by_type !== null &&
      'FAIL' in parsed.num_failures_by_type &&
      typeof parsed.num_failures_by_type.FAIL === 'number'
    ) {
      return parsed.num_failures_by_type.FAIL === 0 ? 0 : 1;
    }
  } catch {
    // Outcome file missing or unreadable (crash/signal/interrupted).
  }
  return childExitCode;
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

async function main(): Promise<void> {
  const callerCwd = process.cwd();
  const genTestsDir = import.meta.dirname;
  const genDir = path.resolve(genTestsDir, '..');
  const {buildDir, projectRoot} = resolveProjectPaths(genDir);
  const devtoolsRoot = path.resolve(projectRoot, '..');
  const sourcePathPrefix =
    path.basename(genDir) === 'for_agents' ? 'for_agents/' : '';

  const ownOptions = {
    retry: {
      type: 'boolean',
      default: false,
    },
    retries: {
      type: 'string',
    },
    repeat: {
      type: 'string',
    },
    // Chromium's test infrastructure uses these names for --repeat and
    // --retries. Its bots pass them when they run failed tests again.
    'isolated-script-test-repeat': {
      type: 'string',
    },
    'isolated-script-test-launcher-retry-limit': {
      type: 'string',
    },
    'expectations-file': {
      type: 'string',
    },
    'isolated-script-test-output': {
      type: 'string',
    },
    'isolated-script-test-perf-output': {
      type: 'string',
    },
    'isolated-script-test-filter': {
      type: 'string',
      multiple: true,
    },
    'isolated-script-test-filter-file': {
      type: 'string',
      multiple: true,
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

  const optionTokens = tokens.filter(token => token.kind === 'option');
  const shouldRetry = values.retry === true;
  const retries = parseNonNegativeIntOption(
    optionTokens,
    ['retries', 'isolated-script-test-launcher-retry-limit'],
    shouldRetry ? 2 : 0,
  );
  const repeat = Math.max(
    1,
    parseNonNegativeIntOption(
      optionTokens,
      ['repeat', 'isolated-script-test-repeat'],
      1,
    ),
  );
  const isolatedScriptTestOutput =
    typeof values['isolated-script-test-output'] === 'string'
      ? path.resolve(callerCwd, values['isolated-script-test-output'])
      : undefined;
  const expectationsPath =
    typeof values['expectations-file'] === 'string'
      ? path.resolve(callerCwd, values['expectations-file'])
      : path.join(devtoolsRoot, 'test', 'TestExpectations');
  const expectations = loadExpectationsFile(expectationsPath);
  const skippedTestNames = getSkippedTestNames(expectations, platform);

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
  const allTests = loadTestManifest(path.join(genTestsDir, 'tests.txt'));
  const filterTokens = parseFilterTokens(
    extractStringArray(values['isolated-script-test-filter']),
    extractStringArray(values['isolated-script-test-filter-file']),
    callerCwd,
  );
  const shardConfig = parseShardConfig(process.env);

  const {files, matchedBeforeExclusions, namePatterns, skipPatterns} =
    resolveTestSelection({
      allTests,
      userArgs,
      filterTokens,
      skippedTestNames,
      shardConfig,
      sourcePathPrefix,
      projectRoot,
      genDir,
      relGenDir,
    });

  if (files.length === 0) {
    if (
      userArgs.length > 0 &&
      filterTokens.length === 0 &&
      matchedBeforeExclusions === 0
    ) {
      process.stderr.write(`No test files matched: ${userArgs.join(', ')}\n`);
      process.exit(1);
    }
    if (isolatedScriptTestOutput) {
      writeIsolatedScriptTestOutput(isolatedScriptTestOutput, {
        numFailures: 0,
      });
    }
    process.exit(0);
  }

  for (const pattern of namePatterns) {
    flags.push(`--test-name-pattern=${pattern}`);
  }
  for (const pattern of skipPatterns) {
    flags.push(`--test-skip-pattern=${pattern}`);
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

  const activeExpectations = hasActiveExpectations(
    expectations,
    platform,
    sourcePathPrefix,
  );
  const useResultSinkReporter = Boolean(
    process.env['LUCI_CONTEXT'] ||
    isolatedScriptTestOutput ||
    activeExpectations,
  );
  const baseReporter: 'spec' | 'dot' =
    process.env['NODE_TEST_REPORTER'] === 'dot'
      ? 'dot'
      : process.env['NODE_TEST_REPORTER'] === 'spec' ||
          process.env['CI'] ||
          process.env['LUCI_CONTEXT'] ||
          isolatedScriptTestOutput
        ? 'spec'
        : 'dot';
  const reporter = useResultSinkReporter
    ? pathToFileURL(path.join(genTestsDir, 'resultsink-reporter.js')).href
    : baseReporter;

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

  const outcomeTempDir =
    useResultSinkReporter && !isolatedScriptTestOutput
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'for-agents-test-outcome-'))
      : undefined;
  const outcomePath =
    isolatedScriptTestOutput ??
    (outcomeTempDir ? path.join(outcomeTempDir, 'outcome.json') : undefined);

  async function runTests(attempt: number): Promise<number | null> {
    if (attempt > 1) {
      process.stdout.write(`\nRun attempt ${attempt}...\n\n`);
    }
    if (outcomePath) {
      fs.rmSync(outcomePath, {force: true});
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
          ...(outcomePath ? {ISOLATED_SCRIPT_TEST_OUTPUT: outcomePath} : {}),
          ...(useResultSinkReporter
            ? {RESULTSINK_BASE_REPORTER: baseReporter}
            : {}),
          TEST_EXPECTATIONS_PATH: expectationsPath,
          ...(process.env['RUNNER_DEBUG'] === '1'
            ? {NODE_DEBUG: 'puppeteer:*'}
            : {}),
        },
      });

      child.on('close', code => {
        resolve(reconcileExitCode(code, outcomePath));
      });
    });
  }

  let exitCode: number | null;
  try {
    exitCode = await executeTestRuns({
      repeat,
      retries,
      isolatedScriptTestOutput,
      runTests,
    });
  } finally {
    if (outcomeTempDir) {
      fs.rmSync(outcomeTempDir, {recursive: true, force: true});
    }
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
