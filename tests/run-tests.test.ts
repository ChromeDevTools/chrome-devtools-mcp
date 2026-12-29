// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  caseNameToPattern,
  executeTestRuns,
  hasActiveExpectations,
  loadTestManifest,
  matchesTestPattern,
  normalizeTestPattern,
  parseFilterTokens,
  parseNonNegativeInt,
  parseShardConfig,
  parseTestIdToken,
  reconcileExitCode,
  resolveDefaultChromePath,
  resolveTestSelection,
} from './run-tests.js';
import {createTempDir} from './utils.js';

const SAMPLE_TESTS = [
  'src/formatters/WebAuthnFormatter.test.js',
  'tests/McpContext.test.js',
  'tests/cli.test.js',
  'tests/e2e/telemetry.test.js',
  'tests/tools/pages.test.js',
  'tests/tools/slim/tools.test.js',
  'tests/utils/bytes.test.js',
  'tests/utils/id.test.js',
];

const PROJECT_ROOT = path.resolve('/repo');
const GEN_DIR = path.resolve('/repo/out/Default/gen');
const REL_GEN_DIR = 'out/Default/gen';

function compilePattern(pattern: string): RegExp {
  const match = pattern.match(/^\/(.*)\/([a-z]*)$/);
  return match ? new RegExp(match[1], match[2]) : new RegExp(pattern);
}

function createEmptyFiles(root: string, files: string[][]): string[] {
  return files.map(parts => {
    const file = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, '');
    return file;
  });
}

describe('run-tests', () => {
  describe('resolveDefaultChromePath', () => {
    // A test that runs on Swarming only gets the files that the GN target
    // lists as runtime dependencies. These do not include the sources.
    it('finds Chrome for Testing in a checkout without the sources', () => {
      using dir = createTempDir('run-tests-chrome-');
      const macApp = [
        'Google Chrome for Testing.app',
        'Contents',
        'MacOS',
        'Google Chrome for Testing',
      ];
      const browsers = createEmptyFiles(
        path.join(dir.path, 'third_party', 'chrome'),
        [
          ['chrome-linux', 'chrome-linux64', 'chrome'],
          ['chrome-mac-arm64', 'chrome-mac-arm64', ...macApp],
          ['chrome-mac-x64', 'chrome-mac-x64', ...macApp],
          ['chrome-win', 'chrome-win64', 'chrome.exe'],
        ],
      );

      const chromePath = resolveDefaultChromePath(
        dir.path,
        path.join(dir.path, 'out', 'Default'),
      );

      assert.ok(chromePath);
      assert.ok(browsers.includes(chromePath));
    });

    it('finds the browser that a Chromium build puts in the build directory', () => {
      using dir = createTempDir('run-tests-chrome-');
      const buildDir = path.join(dir.path, 'out', 'Default');
      const browsers = createEmptyFiles(buildDir, [
        ['chrome'],
        ['Chromium.app', 'Contents', 'MacOS', 'Chromium'],
        ['chrome.exe'],
      ]);

      const chromePath = resolveDefaultChromePath(
        path.join(dir.path, 'third_party', 'devtools-frontend', 'src'),
        buildDir,
      );

      assert.ok(chromePath);
      assert.ok(browsers.includes(chromePath));
    });

    it('returns undefined when there is no browser', () => {
      using dir = createTempDir('run-tests-chrome-');

      assert.strictEqual(
        resolveDefaultChromePath(
          dir.path,
          path.join(dir.path, 'out', 'Default'),
        ),
        undefined,
      );
    });
  });
  describe('loadTestManifest', () => {
    it('parses, normalizes, and deduplicates tests.txt entries', () => {
      using dir = createTempDir('run-tests-manifest-');
      const manifestPath = path.join(dir.path, 'tests.txt');
      fs.writeFileSync(
        manifestPath,
        [
          'McpContext.test.js',
          '',
          '  utils\\bytes.test.js  ',
          'utils/bytes.test.js',
          'tools/pages.test.js',
        ].join('\r\n'),
      );

      assert.deepStrictEqual(loadTestManifest(manifestPath), [
        'McpContext.test.js',
        'utils/bytes.test.js',
        'tools/pages.test.js',
      ]);
    });

    it('throws a descriptive error when tests.txt is missing', () => {
      using dir = createTempDir('run-tests-missing-');
      const missingPath = path.join(dir.path, 'tests.txt');
      assert.throws(
        () => loadTestManifest(missingPath),
        /Missing GN test manifest/,
      );
    });
  });

  describe('normalizeTestPattern and matchesTestPattern', () => {
    const opts = {
      projectRoot: PROJECT_ROOT,
      genDir: GEN_DIR,
      relGenDir: REL_GEN_DIR,
    };

    it('normalizes .ts, for_agents/, genDir, and absolute paths', () => {
      assert.strictEqual(
        normalizeTestPattern('tests/utils/bytes.test.ts', opts),
        'tests/utils/bytes.test.js',
      );
      assert.strictEqual(
        normalizeTestPattern('for_agents/tests/utils/bytes.test.ts', opts),
        'tests/utils/bytes.test.js',
      );
      assert.strictEqual(
        normalizeTestPattern('out/Default/gen/tests/utils/bytes.test.js', opts),
        'tests/utils/bytes.test.js',
      );
      assert.strictEqual(
        normalizeTestPattern(
          path.join(PROJECT_ROOT, 'tests', 'utils', 'bytes.test.ts'),
          opts,
        ),
        'tests/utils/bytes.test.js',
      );
      assert.strictEqual(
        normalizeTestPattern(
          path.join(GEN_DIR, 'tests', 'utils', 'bytes.test.js'),
          opts,
        ),
        'tests/utils/bytes.test.js',
      );
    });

    it('matches exact paths, directories, and CLI globs', () => {
      assert.strictEqual(
        matchesTestPattern(
          'tests/utils/bytes.test.js',
          'tests/utils/bytes.test.js',
        ),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tests/utils/bytes.test.js', 'utils/bytes.test.js'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tests/utils/bytes.test.js', 'tests/utils/'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tests/utils/bytes.test.js', 'tests/utils'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern(
          'tests/tools/pages.test.js',
          'tests/tools/*.test.js',
        ),
        true,
      );
      assert.strictEqual(
        matchesTestPattern(
          'tests/tools/slim/tools.test.js',
          'tests/tools/*.test.js',
        ),
        false,
      );
      assert.strictEqual(
        matchesTestPattern(
          'tests/tools/slim/tools.test.js',
          'tests/tools/**/*.test.js',
        ),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tests/cli.test.js', 'tests'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('src/formatters/WebAuthnFormatter.test.js', 'tests'),
        false,
      );
      assert.strictEqual(
        matchesTestPattern('src/formatters/WebAuthnFormatter.test.js', 'src'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('src/formatters/WebAuthnFormatter.test.js', 'src/'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern(
          'src/formatters/WebAuthnFormatter.test.js',
          'src/formatters/WebAuthnFormatter.test.js',
        ),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('src/formatters/WebAuthnFormatter.test.js', '*'),
        true,
      );
    });
  });

  describe('parseFilterTokens and parseTestIdToken', () => {
    it('parses ::-separated filter args and filter files', () => {
      using dir = createTempDir('run-tests-filter-');
      const filterFile = path.join(dir.path, 'filters.txt');
      fs.writeFileSync(
        filterFile,
        [
          '# comment line',
          'tests/utils/id.test.ts # inline comment',
          '',
          'tests/cli.test.ts:: -tests/e2e/telemetry.test.ts',
        ].join('\n'),
      );

      assert.deepStrictEqual(
        parseFilterTokens(
          [
            'tests/utils/bytes.test.ts:parseByteSize:case1::tests/McpContext.test.ts',
          ],
          ['filters.txt'],
          dir.path,
        ),
        [
          'tests/utils/bytes.test.ts:parseByteSize:case1',
          'tests/McpContext.test.ts',
          'tests/utils/id.test.ts',
          'tests/cli.test.ts',
          '-tests/e2e/telemetry.test.ts',
        ],
      );
    });

    it('splits clean test IDs into file pattern and case name', () => {
      assert.deepStrictEqual(
        parseTestIdToken(
          'for_agents/tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
        ),
        {
          negated: false,
          filePattern: 'for_agents/tests/utils/bytes.test.ts',
          caseName: 'parseByteSize:should parse bytes units',
        },
      );
      assert.deepStrictEqual(parseTestIdToken('tests/utils/bytes.test.ts:*'), {
        negated: false,
        filePattern: 'tests/utils/bytes.test.ts',
        caseName: undefined,
      });
      assert.deepStrictEqual(parseTestIdToken('-tests/e2e/telemetry.test.ts'), {
        negated: true,
        filePattern: 'tests/e2e/telemetry.test.ts',
      });
      assert.deepStrictEqual(
        parseTestIdToken('C:\\repo\\tests\\cli.test.ts:cli:parses ws://url'),
        {
          negated: false,
          filePattern: 'C:\\repo\\tests\\cli.test.ts',
          caseName: 'cli:parses ws://url',
        },
      );
      assert.deepStrictEqual(
        parseTestIdToken(
          'tests/cli.test.ts:cli:loads config.ts: parses options',
        ),
        {
          negated: false,
          filePattern: 'tests/cli.test.ts',
          caseName: 'cli:loads config.ts: parses options',
        },
      );
    });
  });

  describe('caseNameToPattern', () => {
    it('matches nested case names including colons in test titles', () => {
      const pattern = compilePattern(
        caseNameToPattern(
          'McpContext:keeps pages with chrome://newtab/ and chrome://inspect',
        ),
      );
      assert.strictEqual(
        pattern.test('keeps pages with chrome://newtab/ and chrome://inspect'),
        true,
      );
      assert.strictEqual(pattern.test('other test'), false);
    });

    it('matches escaped DevTools exact test IDs case-insensitively', () => {
      const pattern = compilePattern(
        caseNameToPattern('parsebytesize:should_parse_bytes_units'),
      );
      assert.strictEqual(pattern.test('should parse bytes units'), true);
      assert.strictEqual(pattern.test('should parse kilobytes units'), false);
    });

    it('escapes regex metacharacters and converts trailing :* to suite match', () => {
      const suitePattern = compilePattern(caseNameToPattern('parseByteSize:*'));
      assert.strictEqual(suitePattern.test('parseByteSize'), true);
      assert.strictEqual(suitePattern.test('byteSizeRangeSchema'), false);

      const specialPattern = compilePattern(
        caseNameToPattern('suite:handles (a+b) [1]'),
      );
      assert.strictEqual(specialPattern.test('handles (a+b) [1]'), true);
      assert.strictEqual(specialPattern.test('handles aaab 1'), false);
    });

    it('unescapes shell metacharacter tokens back to literal characters', () => {
      const arrowPattern = compilePattern(
        caseNameToPattern('suite:resolves_let_-_gt__var'),
      );
      assert.strictEqual(arrowPattern.test('resolves let -> var'), true);
      assert.strictEqual(arrowPattern.test('resolves let -_gt_ var'), true);
      assert.strictEqual(arrowPattern.test('resolves let - var'), false);

      const tagPattern = compilePattern(
        caseNameToPattern('suite:inline__lt_script_gt__tags'),
      );
      assert.strictEqual(tagPattern.test('inline <script> tags'), true);
      assert.strictEqual(tagPattern.test('inline script tags'), false);

      const allMetaPattern = compilePattern(
        caseNameToPattern(
          'suite:handles_a__amp__b__pipe__c__caret__d__pct___dblquote_e_dblquote_',
        ),
      );
      assert.strictEqual(
        allMetaPattern.test('handles a & b | c ^ d % "e"'),
        true,
      );
      assert.strictEqual(allMetaPattern.test('handles a & b'), false);
      assert.strictEqual(allMetaPattern.test('c'), false);
    });
  });

  describe('parseShardConfig', () => {
    it('defaults to a single shard when unset', () => {
      assert.deepStrictEqual(parseShardConfig({}), {
        shardIndex: 0,
        totalShards: 1,
      });
    });

    it('parses valid GTEST shard env vars', () => {
      assert.deepStrictEqual(
        parseShardConfig({GTEST_SHARD_INDEX: '2', GTEST_TOTAL_SHARDS: '4'}),
        {shardIndex: 2, totalShards: 4},
      );
    });

    it('rejects invalid shard env vars', () => {
      assert.throws(
        () =>
          parseShardConfig({GTEST_SHARD_INDEX: '4', GTEST_TOTAL_SHARDS: '4'}),
        /Invalid GTEST_SHARD_INDEX/,
      );
      assert.throws(
        () =>
          parseShardConfig({GTEST_SHARD_INDEX: '0', GTEST_TOTAL_SHARDS: '0'}),
        /Invalid GTEST_TOTAL_SHARDS/,
      );
      assert.throws(
        () =>
          parseShardConfig({
            GTEST_SHARD_INDEX: 'abc',
            GTEST_TOTAL_SHARDS: '2',
          }),
        /Invalid GTEST_SHARD_INDEX/,
      );
    });
  });

  describe('resolveTestSelection', () => {
    it('partitions tests completely and disjointly across shards', () => {
      const totalShards = 3;
      const seen = new Map<string, number>();

      for (let shardIndex = 0; shardIndex < totalShards; shardIndex++) {
        const result = resolveTestSelection({
          allTests: SAMPLE_TESTS,
          userArgs: [],
          filterTokens: [],
          shardConfig: {shardIndex, totalShards},
          sourcePathPrefix: 'for_agents/',
          projectRoot: PROJECT_ROOT,
          genDir: GEN_DIR,
          relGenDir: REL_GEN_DIR,
        });
        for (const file of result.files) {
          assert.strictEqual(
            seen.has(file),
            false,
            `File ${file} appeared in multiple shards`,
          );
          seen.set(file, shardIndex);
        }
      }

      assert.strictEqual(seen.size, SAMPLE_TESTS.length);
    });

    it('applies CLI globs, positive/negative filters, and case patterns', () => {
      const result = resolveTestSelection({
        allTests: SAMPLE_TESTS,
        userArgs: ['tests/utils/*.test.ts'],
        filterTokens: [
          'for_agents/tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
          '-tests/utils/bytes.test.ts:parseByteSize:should throw for invalid inputs',
        ],
        shardConfig: {shardIndex: 0, totalShards: 1},
        sourcePathPrefix: '',
        projectRoot: PROJECT_ROOT,
        genDir: GEN_DIR,
        relGenDir: REL_GEN_DIR,
      });

      assert.deepStrictEqual(result.files, [
        'out/Default/gen/tests/utils/bytes.test.js',
      ]);
      assert.strictEqual(result.namePatterns.length, 1);
      assert.strictEqual(
        compilePattern(result.namePatterns[0]).test('should parse bytes units'),
        true,
      );
      assert.strictEqual(result.skipPatterns.length, 1);
      assert.strictEqual(
        compilePattern(result.skipPatterns[0]).test(
          'should throw for invalid inputs',
        ),
        true,
      );
    });

    it('omits namePatterns when mixing file-only and case-level filters', () => {
      const result = resolveTestSelection({
        allTests: SAMPLE_TESTS,
        userArgs: [],
        filterTokens: [
          'tests/utils/id.test.ts',
          'tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
        ],
        shardConfig: {shardIndex: 0, totalShards: 1},
        sourcePathPrefix: '',
        projectRoot: PROJECT_ROOT,
        genDir: GEN_DIR,
        relGenDir: REL_GEN_DIR,
      });

      assert.deepStrictEqual(result.files, [
        'out/Default/gen/tests/utils/bytes.test.js',
        'out/Default/gen/tests/utils/id.test.js',
      ]);
      assert.deepStrictEqual(result.namePatterns, []);
    });

    it('excludes files matching file-level negative filters', () => {
      const result = resolveTestSelection({
        allTests: SAMPLE_TESTS,
        userArgs: ['tests/utils/*.test.ts'],
        filterTokens: ['-tests/utils/id.test.ts'],
        shardConfig: {shardIndex: 0, totalShards: 1},
        sourcePathPrefix: '',
        projectRoot: PROJECT_ROOT,
        genDir: GEN_DIR,
        relGenDir: REL_GEN_DIR,
      });

      assert.deepStrictEqual(result.files, [
        'out/Default/gen/tests/utils/bytes.test.js',
      ]);
    });
  });

  describe('end-to-end runner protocol flags', () => {
    function runRunner(
      args: string[],
      extraEnv: NodeJS.ProcessEnv = {},
    ): Promise<{exitCode: number | null; stdout: string; stderr: string}> {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
      };
      delete childEnv['NODE_TEST_CONTEXT'];
      delete childEnv['LUCI_CONTEXT'];
      delete childEnv['ISOLATED_SCRIPT_TEST_OUTPUT'];
      delete childEnv['RESULTSINK_BASE_REPORTER'];
      delete childEnv['NODE_TEST_REPORTER'];
      delete childEnv['CI'];
      delete childEnv['FOR_AGENTS_RUN_TESTS_FORCE_FAIL'];
      delete childEnv['GTEST_SHARD_INDEX'];
      delete childEnv['GTEST_TOTAL_SHARDS'];
      Object.assign(childEnv, extraEnv);

      return new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [path.join(import.meta.dirname, 'run-tests.js'), ...args],
          {
            cwd: process.cwd(),
            stdio: 'pipe',
            env: childEnv,
          },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => {
          stdout += String(chunk);
        });
        child.stderr.on('data', chunk => {
          stderr += String(chunk);
        });
        child.on('error', reject);
        child.on('close', code => {
          resolve({exitCode: code, stdout, stderr});
        });
      });
    }

    it('exits non-zero when CLI test paths match no files', async () => {
      const {exitCode, stderr} = await runRunner([
        'tests/does-not-exist.test.ts',
      ]);

      assert.strictEqual(exitCode, 1);
      assert.ok(stderr.includes('No test files matched'));
    });

    it('runs a single test via --isolated-script-test-filter and writes output', async () => {
      using dir = createTempDir('run-tests-e2e-filter-');
      const outputPath = path.join(dir.path, 'output.json');

      const {exitCode, stdout, stderr} = await runRunner([
        `--isolated-script-test-output=${outputPath}`,
        '--isolated-script-test-filter=tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
      ]);

      assert.strictEqual(exitCode, 0, stderr);
      assert.ok(
        stdout.includes('should parse bytes units'),
        `Expected filtered test in output:\n${stdout}`,
      );
      assert.strictEqual(
        stdout.includes('should parse kilobytes units'),
        false,
        `Unexpected unfiltered test in output:\n${stdout}`,
      );
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.version, 3);
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    });

    it('exits 0 and writes valid output when a shard has zero matching tests', async () => {
      using dir = createTempDir('run-tests-e2e-empty-shard-');
      const outputPath = path.join(dir.path, 'output.json');

      // Find a shard out of 2 that does not contain utils/bytes.test.js.
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      const shard0 = resolveTestSelection({
        allTests: ['tests/utils/bytes.test.js'],
        userArgs: [],
        filterTokens: [],
        shardConfig: {shardIndex: 0, totalShards: 2},
        sourcePathPrefix,
        projectRoot: PROJECT_ROOT,
        genDir: GEN_DIR,
        relGenDir: REL_GEN_DIR,
      });
      const emptyShardIndex = shard0.files.length === 0 ? '0' : '1';

      const {exitCode, stdout, stderr} = await runRunner(
        [
          `--isolated-script-test-output=${outputPath}`,
          'tests/utils/bytes.test.ts',
        ],
        {
          GTEST_SHARD_INDEX: emptyShardIndex,
          GTEST_TOTAL_SHARDS: '2',
        },
      );

      assert.strictEqual(exitCode, 0, stderr);
      assert.strictEqual(stdout, '');
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.version, 3);
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    });

    it('runs multiple iterations with --repeat and writes passing output', async () => {
      using dir = createTempDir('run-tests-e2e-repeat-');
      const outputPath = path.join(dir.path, 'output.json');

      const {exitCode, stdout, stderr} = await runRunner([
        '--repeat=2',
        `--isolated-script-test-output=${outputPath}`,
        '--isolated-script-test-filter=tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
      ]);

      assert.strictEqual(exitCode, 0, stderr);
      assert.ok(stdout.includes('Repeat 1/2...'), stdout);
      assert.ok(stdout.includes('Repeat 2/2...'), stdout);
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    });

    it('exits non-zero for invalid --repeat or --retries values', async () => {
      const badRepeat = await runRunner(['--repeat=abc']);
      assert.notStrictEqual(badRepeat.exitCode, 0);
      assert.ok(badRepeat.stderr.includes("Invalid --repeat value 'abc'"));

      const badRetries = await runRunner(['--retries=-1']);
      assert.notStrictEqual(badRetries.exitCode, 0);
      assert.ok(badRetries.stderr.includes("Invalid --retries value '-1'"));
    });

    it('runs multiple iterations with --isolated-script-test-repeat', async () => {
      const {exitCode, stdout, stderr} = await runRunner([
        '--isolated-script-test-repeat=2',
        '--isolated-script-test-filter=tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
      ]);

      assert.strictEqual(exitCode, 0, stderr);
      assert.ok(stdout.includes('Repeat 1/2...'), stdout);
      assert.ok(stdout.includes('Repeat 2/2...'), stdout);
    });

    it('runs a failed test again with --isolated-script-test-launcher-retry-limit', async () => {
      const failingTest =
        'tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails when requested';
      const {exitCode, stdout, stderr} = await runRunner(
        [
          '--isolated-script-test-launcher-retry-limit=1',
          `--isolated-script-test-filter=${failingTest}`,
        ],
        {FOR_AGENTS_RUN_TESTS_FORCE_FAIL: '1'},
      );

      assert.strictEqual(exitCode, 1, `${stdout}\n${stderr}`);
      assert.ok(stdout.includes('Run attempt 2...'), stdout);
      assert.strictEqual(stdout.includes('Run attempt 3...'), false, stdout);
    });

    it('uses the option that comes last when both names of an option are given', async () => {
      const failingTest =
        'tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails when requested';
      const env = {FOR_AGENTS_RUN_TESTS_FORCE_FAIL: '1'};

      const chromiumNameLast = await runRunner(
        [
          '--retries=0',
          '--isolated-script-test-launcher-retry-limit=1',
          `--isolated-script-test-filter=${failingTest}`,
        ],
        env,
      );
      assert.ok(
        chromiumNameLast.stdout.includes('Run attempt 2...'),
        chromiumNameLast.stdout,
      );

      const chromiumNameFirst = await runRunner(
        [
          '--isolated-script-test-launcher-retry-limit=1',
          '--retries=0',
          `--isolated-script-test-filter=${failingTest}`,
        ],
        env,
      );
      assert.strictEqual(
        chromiumNameFirst.stdout.includes('Run attempt 2...'),
        false,
        chromiumNameFirst.stdout,
      );
    });

    it('names --isolated-script-test-launcher-retry-limit in the error for an invalid value', async () => {
      const {exitCode, stderr} = await runRunner([
        '--isolated-script-test-launcher-retry-limit=abc',
      ]);

      assert.notStrictEqual(exitCode, 0);
      assert.ok(
        stderr.includes(
          "Invalid --isolated-script-test-launcher-retry-limit value 'abc'",
        ),
        stderr,
      );
    });

    it('skips tests listed in --expectations-file', async () => {
      using dir = createTempDir('run-tests-e2e-expectations-');
      const outputPath = path.join(dir.path, 'output.json');
      const expectationsPath = path.join(dir.path, 'TestExpectations');
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      fs.writeFileSync(
        expectationsPath,
        `crbug.com/1 ${sourcePathPrefix}tests/utils/bytes.test.ts:parsebytesize:should_parse_bytes_units [ Skip ]\n`,
      );

      const {exitCode, stdout, stderr} = await runRunner([
        `--expectations-file=${expectationsPath}`,
        `--isolated-script-test-output=${outputPath}`,
        'tests/utils/bytes.test.ts',
      ]);

      assert.strictEqual(exitCode, 0, stderr);
      assert.ok(stdout.includes('should parse kilobytes units'), stdout);
      assert.ok(
        stdout.includes('should parse bytes units') === false ||
          stdout.includes('skipped'),
        stdout,
      );
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    });

    it('exits 0 when all matched files are skipped by --expectations-file', async () => {
      using dir = createTempDir('run-tests-e2e-expectations-file-skip-');
      const outputPath = path.join(dir.path, 'output.json');
      const expectationsPath = path.join(dir.path, 'TestExpectations');
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      fs.writeFileSync(
        expectationsPath,
        `crbug.com/1 ${sourcePathPrefix}tests/utils/bytes.test.ts [ Skip ]\n`,
      );

      const {exitCode, stdout, stderr} = await runRunner([
        `--expectations-file=${expectationsPath}`,
        `--isolated-script-test-output=${outputPath}`,
        'tests/utils/bytes.test.ts',
      ]);

      assert.strictEqual(exitCode, 0, stderr);
      assert.strictEqual(stdout, '');
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 0);
    });

    it('exits 0 locally without retrying when a [ Failure ] test fails', async () => {
      using dir = createTempDir('run-tests-e2e-expected-fail-');
      const expectationsPath = path.join(dir.path, 'TestExpectations');
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      fs.writeFileSync(
        expectationsPath,
        `crbug.com/1 ${sourcePathPrefix}tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails_when_requested [ Failure ]\n`,
      );

      const {exitCode, stdout, stderr} = await runRunner(
        [
          '--retries=1',
          `--expectations-file=${expectationsPath}`,
          '--isolated-script-test-filter=tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails when requested',
        ],
        {FOR_AGENTS_RUN_TESTS_FORCE_FAIL: '1'},
      );

      assert.strictEqual(exitCode, 0, `${stdout}\n${stderr}`);
      assert.ok(
        stdout.includes('[TestExpectations] Expected failure:'),
        stdout,
      );
      assert.ok(
        stdout.includes(
          '[TestExpectations] All failures were expected! Overriding exit code to 0.',
        ),
        stdout,
      );
      assert.strictEqual(stdout.includes('Run attempt 2'), false, stdout);
    });

    it('exits 0 for [ Failure Pass ] on both failing and passing runs', async () => {
      using dir = createTempDir('run-tests-e2e-failure-pass-');
      const outputPath = path.join(dir.path, 'output.json');
      const expectationsPath = path.join(dir.path, 'TestExpectations');
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      fs.writeFileSync(
        expectationsPath,
        `crbug.com/1 ${sourcePathPrefix}tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails_when_requested [ Failure Pass ]\n`,
      );

      const failingRun = await runRunner(
        [
          '--repeat=2',
          `--expectations-file=${expectationsPath}`,
          `--isolated-script-test-output=${outputPath}`,
          '--isolated-script-test-filter=tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails when requested',
        ],
        {FOR_AGENTS_RUN_TESTS_FORCE_FAIL: '1'},
      );

      assert.strictEqual(
        failingRun.exitCode,
        0,
        `${failingRun.stdout}\n${failingRun.stderr}`,
      );
      const failingIsolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(failingIsolated.interrupted, false);
      assert.strictEqual(failingIsolated.num_failures_by_type.FAIL, 0);

      const passingRun = await runRunner([
        `--expectations-file=${expectationsPath}`,
        `--isolated-script-test-output=${outputPath}`,
        '--isolated-script-test-filter=tests/run-tests.test.ts:run-tests:expected-failure-fixture:fails when requested',
      ]);

      assert.strictEqual(
        passingRun.exitCode,
        0,
        `${passingRun.stdout}\n${passingRun.stderr}`,
      );
      const passingIsolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(passingIsolated.interrupted, false);
      assert.strictEqual(passingIsolated.num_failures_by_type.FAIL, 0);
    });

    it('exits 1 when a [ Failure ] test unexpectedly passes', async () => {
      using dir = createTempDir('run-tests-e2e-unexpected-pass-');
      const outputPath = path.join(dir.path, 'output.json');
      const expectationsPath = path.join(dir.path, 'TestExpectations');
      const sourcePathPrefix =
        path.basename(path.resolve(import.meta.dirname, '..')) === 'for_agents'
          ? 'for_agents/'
          : '';
      fs.writeFileSync(
        expectationsPath,
        `crbug.com/1 ${sourcePathPrefix}tests/utils/bytes.test.ts:parsebytesize:should_parse_bytes_units [ Failure ]\n`,
      );

      const localRun = await runRunner([
        `--expectations-file=${expectationsPath}`,
        '--isolated-script-test-filter=tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
      ]);

      assert.strictEqual(
        localRun.exitCode,
        1,
        `${localRun.stdout}\n${localRun.stderr}`,
      );
      assert.ok(
        localRun.stdout.includes('[TestExpectations] Unexpected pass:'),
        localRun.stdout,
      );
      assert.ok(
        localRun.stdout.includes(
          '[TestExpectations] 1 unexpected passes! Overriding exit code to 1.',
        ),
        localRun.stdout,
      );

      const isolatedRun = await runRunner([
        `--expectations-file=${expectationsPath}`,
        `--isolated-script-test-output=${outputPath}`,
        '--isolated-script-test-filter=tests/utils/bytes.test.ts:parseByteSize:should parse bytes units',
      ]);

      assert.strictEqual(
        isolatedRun.exitCode,
        1,
        `${isolatedRun.stdout}\n${isolatedRun.stderr}`,
      );
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 1);
    });
  });

  describe('expected-failure-fixture', () => {
    it('fails when requested', () => {
      assert.notStrictEqual(
        process.env['FOR_AGENTS_RUN_TESTS_FORCE_FAIL'],
        '1',
        'Forced failure for TestExpectations e2e test',
      );
    });
  });

  describe('hasActiveExpectations', () => {
    it('detects active non-Skip expectations for the current suite and platform', () => {
      assert.strictEqual(
        hasActiveExpectations(
          [
            {
              line: 'crbug.com/1 for_agents/tests/utils/bytes.test.ts [ Skip ]',
              testName: 'for_agents/tests/utils/bytes.test.ts',
              results: ['Skip'],
            },
            {
              line: 'crbug.com/1 front_end/core/common/common.test.ts [ Failure ]',
              testName: 'front_end/core/common/common.test.ts',
              results: ['Failure'],
            },
            {
              line: 'crbug.com/1 [ win ] for_agents/tests/utils/bytes.test.ts [ Failure ]',
              testName: 'for_agents/tests/utils/bytes.test.ts',
              results: ['Failure'],
              platforms: ['win'],
            },
          ],
          'linux',
          'for_agents/',
        ),
        false,
      );

      assert.strictEqual(
        hasActiveExpectations(
          [
            {
              line: 'crbug.com/1 [ linux ] for_agents/tests/utils/bytes.test.ts [ Failure Pass ]',
              testName: 'for_agents/tests/utils/bytes.test.ts',
              results: ['Failure', 'Pass'],
              platforms: ['linux'],
            },
          ],
          'linux',
          'for_agents/',
        ),
        true,
      );

      assert.strictEqual(
        hasActiveExpectations(
          [
            {
              line: 'crbug.com/1 [ linux ] for_agents/src/formatters/WebAuthnFormatter.test.ts [ Failure ]',
              testName: 'for_agents/src/formatters/WebAuthnFormatter.test.ts',
              results: ['Failure'],
              platforms: ['linux'],
            },
          ],
          'linux',
          'for_agents/',
        ),
        true,
      );
    });
  });

  describe('reconcileExitCode', () => {
    it('uses outcome numFailures when written and preserves non-zero on missing file or signal', () => {
      using dir = createTempDir('run-tests-reconcile-');
      const outcomePath = path.join(dir.path, 'outcome.json');

      assert.strictEqual(reconcileExitCode(1, outcomePath), 1);
      assert.strictEqual(reconcileExitCode(null, outcomePath), null);

      fs.writeFileSync(
        outcomePath,
        JSON.stringify({num_failures_by_type: {FAIL: 0}}),
      );
      assert.strictEqual(reconcileExitCode(1, outcomePath), 0);
      assert.strictEqual(reconcileExitCode(null, outcomePath), null);

      fs.writeFileSync(
        outcomePath,
        JSON.stringify({num_failures_by_type: {FAIL: 2}}),
      );
      assert.strictEqual(reconcileExitCode(0, outcomePath), 1);
    });
  });

  describe('parseNonNegativeInt', () => {
    it('returns fallback when unset or non-string', () => {
      assert.strictEqual(parseNonNegativeInt('repeat', undefined, 1), 1);
      assert.strictEqual(parseNonNegativeInt('retries', true, 2), 2);
    });

    it('parses valid non-negative integers', () => {
      assert.strictEqual(parseNonNegativeInt('retries', '0', 2), 0);
      assert.strictEqual(parseNonNegativeInt('retries', '5', 0), 5);
      assert.strictEqual(parseNonNegativeInt('repeat', '10', 1), 10);
    });

    it('throws on invalid values', () => {
      assert.throws(
        () => parseNonNegativeInt('repeat', '-1', 1),
        /Invalid --repeat value '-1'/,
      );
      assert.throws(
        () => parseNonNegativeInt('retries', '1.5', 0),
        /Invalid --retries value '1\.5'/,
      );
      assert.throws(
        () => parseNonNegativeInt('retries', '', 0),
        /Invalid --retries value ''/,
      );
    });
  });

  describe('executeTestRuns', () => {
    it('retries failing runs up to retries times and succeeds on passing attempt', async () => {
      const attempts: number[] = [];
      const outcomes = [1, 1, 0];
      const exitCode = await executeTestRuns({
        repeat: 1,
        retries: 2,
        runTests: async attempt => {
          attempts.push(attempt);
          return outcomes.shift() ?? 1;
        },
        log: () => {},
      });

      assert.strictEqual(exitCode, 0);
      assert.deepStrictEqual(attempts, [1, 2, 3]);
    });

    it('returns non-zero when all retry attempts fail', async () => {
      const attempts: number[] = [];
      const exitCode = await executeTestRuns({
        repeat: 1,
        retries: 1,
        runTests: async attempt => {
          attempts.push(attempt);
          return 1;
        },
        log: () => {},
      });

      assert.strictEqual(exitCode, 1);
      assert.deepStrictEqual(attempts, [1, 2]);
    });

    it('preserves failure in isolatedScriptTestOutput when an earlier repeat fails and final repeat passes', async () => {
      using dir = createTempDir('run-tests-repeat-reconcile-');
      const outputPath = path.join(dir.path, 'output.json');
      const outcomes = [1, 0];
      const logs: string[] = [];

      const exitCode = await executeTestRuns({
        repeat: 2,
        retries: 0,
        isolatedScriptTestOutput: outputPath,
        runTests: async () => {
          const code = outcomes.shift() ?? 0;
          fs.writeFileSync(
            outputPath,
            JSON.stringify({
              version: 3,
              interrupted: false,
              num_failures_by_type: {FAIL: code === 0 ? 0 : 1},
            }),
          );
          return code;
        },
        log: msg => logs.push(msg),
      });

      assert.strictEqual(exitCode, 1);
      assert.deepStrictEqual(logs, ['\nRepeat 1/2...\n', '\nRepeat 2/2...\n']);
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, false);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 1);
    });

    it('writes interrupted fallback output when runner exits non-zero without writing output', async () => {
      using dir = createTempDir('run-tests-missing-output-');
      const outputPath = path.join(dir.path, 'output.json');

      const exitCode = await executeTestRuns({
        repeat: 1,
        retries: 0,
        isolatedScriptTestOutput: outputPath,
        runTests: async () => 1,
        log: () => {},
      });

      assert.strictEqual(exitCode, 1);
      const isolated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      assert.strictEqual(isolated.interrupted, true);
      assert.strictEqual(isolated.num_failures_by_type.FAIL, 1);
    });
  });

  describe('resolveTestSelection with skippedTestNames', () => {
    it('excludes skipped files and emits skipPatterns only for selected files', () => {
      const result = resolveTestSelection({
        allTests: SAMPLE_TESTS,
        userArgs: ['tests/utils/'],
        filterTokens: [],
        skippedTestNames: [
          'for_agents/tests/utils/id.test.ts',
          'for_agents/tests/utils/bytes.test.ts:parsebytesize:should_parse_bytes_units',
          'for_agents/tests/cli.test.ts:unrelated_suite:unrelated_test',
          'front_end/panels/timeline/timeline.test.ts:other_suite:other_test',
        ],
        shardConfig: {shardIndex: 0, totalShards: 1},
        sourcePathPrefix: 'for_agents/',
        projectRoot: PROJECT_ROOT,
        genDir: GEN_DIR,
        relGenDir: REL_GEN_DIR,
      });

      assert.deepStrictEqual(result.files, [
        `${REL_GEN_DIR}/tests/utils/bytes.test.js`,
      ]);
      assert.strictEqual(result.matchedBeforeExclusions, 2);
      assert.deepStrictEqual(result.skipPatterns, [
        caseNameToPattern('parsebytesize:should_parse_bytes_units'),
      ]);
    });
  });
});
