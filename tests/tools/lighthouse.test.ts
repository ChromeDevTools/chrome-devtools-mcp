// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {describe, it} from 'node:test';

import {lighthouseAudit} from '../../src/tools/lighthouse.js';
import {serverHooks} from '../server.js';
import {html, withMcpContext} from '../utils.js';

describe('lighthouse', () => {
  const server = serverHooks();
  describe('lighthouse_audit', () => {
    it('runs Lighthouse audit by default (navigation, desktop)', async () => {
      server.addHtmlRoute('/test', html`<div>Test</div>`);

      await withMcpContext(async (response, context, args) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        await page.goto(server.getRoute('/test'));
        await mcpPage.emulate({
          viewport: {
            width: 390,
            height: 844,
            deviceScaleFactor: 3,
            isMobile: true,
            hasTouch: true,
            isLandscape: false,
          },
        });
        const readViewport = () =>
          page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight,
            deviceScaleFactor: window.devicePixelRatio,
            screenWidth: screen.width,
            orientation: screen.orientation.type,
            maxTouchPoints: navigator.maxTouchPoints,
          }));
        const emulated = await readViewport();
        assert.strictEqual(emulated.width, 390);
        assert.strictEqual(emulated.deviceScaleFactor, 3);
        assert.ok(emulated.maxTouchPoints > 0);

        await lighthouseAudit(args).handler(
          {
            params: {
              mode: 'navigation',
              device: 'desktop',
            },
            page: mcpPage,
          },
          response,
          context,
        );

        // Lighthouse replaces and then clears the device metrics override, the
        // emulated viewport must be back afterwards.
        assert.deepEqual(await readViewport(), emulated);

        const data = response.attachedLighthouseResult;
        assert.ok(data);

        assert.ok(data.summary);
        assert.strictEqual(data.summary.mode, 'navigation');
        assert.strictEqual(data.summary.device, 'desktop');
        assert.ok(data.reports.length === 2); // json, html
        assert.strictEqual(
          data.failedAudits.length,
          data.summary.audits.failed,
        );

        // Verify files exist
        for (const reportPath of data.reports) {
          const stats = await fs.stat(reportPath);
          assert.ok(stats.isFile());
        }
      });
    });
  });
});
