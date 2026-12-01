/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  loadTestManifest,
  matchesTestPattern,
  normalizeTestPattern,
  parseShardConfig,
  resolveTestSelection,
} from './run-tests.js';
import {createTempDir} from './utils.js';

const SAMPLE_TESTS = [
  'McpContext.test.js',
  'cli.test.js',
  'e2e/telemetry.test.js',
  'tools/pages.test.js',
  'tools/slim/tools.test.js',
  'utils/bytes.test.js',
  'utils/id.test.js',
];

const PROJECT_ROOT = path.resolve('/repo');
const GEN_DIR = path.resolve('/repo/out/Default/gen');
const REL_GEN_DIR = 'out/Default/gen';

describe('run-tests', () => {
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
        matchesTestPattern('utils/bytes.test.js', 'tests/utils/bytes.test.js'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('utils/bytes.test.js', 'utils/bytes.test.js'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('utils/bytes.test.js', 'tests/utils/'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('utils/bytes.test.js', 'tests/utils'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tools/pages.test.js', 'tests/tools/*.test.js'),
        true,
      );
      assert.strictEqual(
        matchesTestPattern('tools/slim/tools.test.js', 'tests/tools/*.test.js'),
        false,
      );
      assert.strictEqual(
        matchesTestPattern(
          'tools/slim/tools.test.js',
          'tests/tools/**/*.test.js',
        ),
        true,
      );
      assert.strictEqual(matchesTestPattern('cli.test.js', 'tests'), true);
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
    it('applies CLI globs against the test manifest', () => {
      assert.deepStrictEqual(
        resolveTestSelection({
          allTests: SAMPLE_TESTS,
          userArgs: ['tests/utils/*.test.ts'],
          shardConfig: {shardIndex: 0, totalShards: 1},
          sourcePathPrefix: '',
          projectRoot: PROJECT_ROOT,
          genDir: GEN_DIR,
          relGenDir: REL_GEN_DIR,
        }),
        {
          files: [
            'out/Default/gen/tests/utils/bytes.test.js',
            'out/Default/gen/tests/utils/id.test.js',
          ],
          matchedBeforeSharding: 2,
        },
      );
    });

    it('partitions tests completely and disjointly across shards', () => {
      const totalShards = 3;
      const seen = new Map<string, number>();

      for (let shardIndex = 0; shardIndex < totalShards; shardIndex++) {
        const {files} = resolveTestSelection({
          allTests: SAMPLE_TESTS,
          userArgs: [],
          shardConfig: {shardIndex, totalShards},
          sourcePathPrefix: 'for_agents/',
          projectRoot: PROJECT_ROOT,
          genDir: GEN_DIR,
          relGenDir: REL_GEN_DIR,
        });
        for (const file of files) {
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

    it('exits 0 and writes valid output when a shard has zero matching tests', async () => {
      using dir = createTempDir('run-tests-e2e-empty-shard-');
      const outputPath = path.join(dir.path, 'output.json');

      const shard0 = resolveTestSelection({
        allTests: ['utils/bytes.test.js'],
        userArgs: [],
        shardConfig: {shardIndex: 0, totalShards: 2},
        sourcePathPrefix: '',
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
  });
});
