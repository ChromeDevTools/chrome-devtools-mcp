// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';

import {navigate, screenshot} from '../../../src/tools/slim/tools.js';
import {screenshots} from '../../snapshot.js';
import {withMcpContext, createTempDir} from '../../utils.js';

describe('slim', () => {
  it('navigates to correct page', async t => {
    await withMcpContext(async (response, context, args) => {
      await navigate(args).handler(
        {
          params: {url: 'data:text/html,<div>Hello MCP</div>'},
          page: context.getSelectedMcpPage(),
        },
        response,
        context,
      );
      const page = context.getSelectedMcpPage().pptrPage;
      assert.strictEqual(
        await page.evaluate(() => document.querySelector('div')?.textContent),
        'Hello MCP',
      );
      assert(!response.includePages);
      t.assert.snapshot(response.responseLines.join('\n'));
    });
  });

  it('with default options', async () => {
    await withMcpContext(async (response, context, args) => {
      const fixture = screenshots.basic;
      const page = context.getSelectedMcpPage().pptrPage;
      await page.setContent(fixture.html);

      await screenshot(args).handler(
        {params: {}, page: context.getSelectedMcpPage()},
        response,
        context,
      );
      assert(path.isAbsolute(response.responseLines[0]));
      assert(fs.existsSync(response.responseLines[0]));
    });
  });

  it('with custom file path', async () => {
    await withMcpContext(async (response, context, args) => {
      const fixture = screenshots.basic;
      const page = context.getSelectedMcpPage().pptrPage;
      await page.setContent(fixture.html);

      using tmpDir = createTempDir();
      const filePath = path.join(tmpDir.path, 'test.png');
      await screenshot(args).handler(
        {params: {filePath}, page: context.getSelectedMcpPage()},
        response,
        context,
      );
      const responseFilePath = response.responseLines[0];
      assert(path.isAbsolute(responseFilePath));
      assert(fs.existsSync(responseFilePath));
      assert.equal(await fs.promises.realpath(filePath), responseFilePath);
    });
  });
});
