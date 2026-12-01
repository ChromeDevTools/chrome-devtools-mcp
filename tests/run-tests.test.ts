/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  loadTestManifest,
  matchesTestPattern,
  normalizeTestPattern,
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

  describe('resolveTestSelection', () => {
    it('applies CLI globs against the test manifest', () => {
      assert.deepStrictEqual(
        resolveTestSelection({
          allTests: SAMPLE_TESTS,
          userArgs: ['tests/utils/*.test.ts'],
          projectRoot: PROJECT_ROOT,
          genDir: GEN_DIR,
          relGenDir: REL_GEN_DIR,
        }),
        [
          'out/Default/gen/tests/utils/bytes.test.js',
          'out/Default/gen/tests/utils/id.test.js',
        ],
      );
    });
  });
});
