// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {ConfigLocator} from '../../src/config/ConfigLocator.js';
import {ConfigParser} from '../../src/config/ConfigParser.js';
import {ToolHandler} from '../../src/ToolHandler.js';
import {ToolCategory} from '../../src/tools/categories.js';
import {definePageTool} from '../../src/tools/ToolDefinition.js';
import {withMcpContext} from '../utils.js';

describe('ToolHandler', () => {
  function parseConfig(argv: string[] = []) {
    const locator = new ConfigLocator();
    sinon.stub(locator, 'locate').returns(undefined);
    return new ConfigParser(
      '1.0.0',
      ['node', 'script.js', ...argv],
      {
        CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: 'true',
      },
      false,
      locator,
    ).parseConfig();
  }

  it('emulates focus before a page tool acts on an untouched background page', async () => {
    const focusStates: boolean[] = [];
    const config = parseConfig();
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      const foregroundPage = await context.browser.newPage();
      await foregroundPage.bringToFront();
      focusStates.push(await page.pptrPage.evaluate(() => document.hasFocus()));

      const tool = definePageTool(() => ({
        name: 'page_tool',
        description: 'A page scoped tool',
        annotations: {category: ToolCategory.INPUT, readOnlyHint: true},
        schema: {},
        blockedByDialog: false,
        concurrency: 'exclusive',
        verifyFilesSchema: {},
        handler: async ({page}) => {
          focusStates.push(
            await page.pptrPage.evaluate(() => document.hasFocus()),
          );
        },
      }))(config.resolved);
      const handler = new ToolHandler(
        tool,
        config,
        async () => context,
        sinon.spy(),
      );

      const result = await handler.handle({pageId: page.id});
      assert.notStrictEqual(result.isError, true);
    });
    assert.deepStrictEqual(focusStates, [false, true]);
  });
});
