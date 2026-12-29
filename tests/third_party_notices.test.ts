// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

const BUNDLE_NAMES = [
  'browser.js',
  'cli.js',
  'devtools-formatter-worker.js',
  'devtools-heap-snapshot-worker.js',
  'index.js',
  'lighthouse-devtools-mcp-bundle.js',
] as const;

function readNoticeFile(relativePath: string): string {
  const fullPath = path.resolve(import.meta.dirname, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`${relativePath} does not exist, run \`npm run build\``);
  }
  return fs.readFileSync(fullPath, 'utf-8').replaceAll('\r', '');
}

function parseNoticeSummary(content: string): Array<{
  name: string;
  license: string;
}> {
  const blocks = content.split(/\n\n-{20} DEPENDENCY DIVIDER -{20}\n\n/);
  const summary: Array<{name: string; license: string}> = [];
  for (const block of blocks) {
    const nameMatch = /^Name: (.+)$/m.exec(block);
    const licenseMatch = /^License: (.+)$/m.exec(block);
    if (nameMatch && licenseMatch) {
      summary.push({name: nameMatch[1], license: licenseMatch[1]});
    }
  }
  return summary;
}

describe('THIRD_PARTY_NOTICES', () => {
  it('matches snapshot', t => {
    const content = readNoticeFile('../src/third_party/THIRD_PARTY_NOTICES');
    const normalizedContent = content.replace(
      /^Version: .*$/gm,
      'Version: <VERSION>',
    );
    t.assert.snapshot(normalizedContent);
  });

  it('generates per-bundle notices matching snapshot', t => {
    const summaries: Record<
      string,
      Array<{name: string; license: string}>
    > = {};
    for (const bundleName of BUNDLE_NAMES) {
      const content = readNoticeFile(
        `../src/third_party/notices/${bundleName}.THIRD_PARTY_NOTICES`,
      );
      const summary = parseNoticeSummary(content);
      assert.ok(
        summary.length > 0,
        `Expected non-empty notices for ${bundleName}`,
      );
      summaries[bundleName] = summary;
    }
    t.assert.snapshot(JSON.stringify(summaries, null, 2));
  });

  it('isolates bundle-specific licenses', () => {
    const indexNotices = readNoticeFile(
      '../src/third_party/notices/index.js.THIRD_PARTY_NOTICES',
    );
    assert.ok(indexNotices.includes('Name: @modelcontextprotocol/server'));
    assert.ok(indexNotices.includes('Name: ajv'));
    assert.ok(indexNotices.includes('Name: content-type'));
    assert.ok(indexNotices.includes('Name: fast-uri'));
    assert.ok(!indexNotices.includes('Name: lighthouse'));
    assert.ok(!indexNotices.includes('Name: axe-core'));
    assert.ok(!indexNotices.includes('MPL-2.0'));

    const cliNotices = readNoticeFile(
      '../src/third_party/notices/cli.js.THIRD_PARTY_NOTICES',
    );
    assert.ok(cliNotices.includes('Name: yargs'));
    assert.ok(cliNotices.includes('Name: semver'));
    assert.ok(cliNotices.includes('Name: chrome-devtools-mcp'));
    assert.ok(!cliNotices.includes('Name: @modelcontextprotocol/server'));
    assert.ok(!cliNotices.includes('Name: lighthouse'));

    for (const worker of [
      'devtools-formatter-worker.js',
      'devtools-heap-snapshot-worker.js',
    ]) {
      const workerNotices = readNoticeFile(
        `../src/third_party/notices/${worker}.THIRD_PARTY_NOTICES`,
      );
      assert.ok(workerNotices.includes('Name: devtools-frontend'));
      assert.ok(workerNotices.includes('License: BSD-3-Clause'));
      assert.ok(!workerNotices.includes('Name: @modelcontextprotocol/server'));
      assert.ok(!workerNotices.includes('Name: ajv'));
      assert.ok(!workerNotices.includes('Name: axe-core'));
    }

    const lighthouseNotices = readNoticeFile(
      '../src/third_party/notices/lighthouse-devtools-mcp-bundle.js.THIRD_PARTY_NOTICES',
    );
    assert.ok(lighthouseNotices.includes('Name: lighthouse'));
    assert.ok(lighthouseNotices.includes('Name: axe-core'));
  });
});
