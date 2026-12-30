// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {takeHeapSnapshot} from '../../src/tools/memory.js';
import {resolveCanonicalPath} from '../../src/utils/files.js';
import {createTempDir, withMcpContext} from '../utils.js';

describe('memory', () => {
  describe('take_heapsnapshot', () => {
    it('with default options', async () => {
      using tmpDir = createTempDir();
      await withMcpContext(async (response, context, args) => {
        const filePath = join(tmpDir.path, 'test-screenshot.heapsnapshot');
        await takeHeapSnapshot(args).handler(
          {params: {filePath}, page: context.getSelectedMcpPage()},
          response,
          context,
        );
        const canonicalFilePath = await resolveCanonicalPath(filePath);
        assert.strictEqual(
          response.responseLines.at(0),
          `Heap snapshot saved to ${canonicalFilePath}`,
        );
        assert.ok(existsSync(filePath));
      });
    });
  });
});
