// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {serverHooks} from '../server.js';
import {html, withMcpContext} from '../utils.js';

describe('WaitForHelper', () => {
  const server = serverHooks();

  it('does not stall when an action opens a dialog without handleDialog', async () => {
    await withMcpContext(async (response, context) => {
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.setContent(html`<button id="b">go</button>`);

      // The action opens a dialog asynchronously and passes no handleDialog.
      // The dialog leaves the renderer paused; without the fix,
      // waitForStableDom's setup evaluation would hang until protocolTimeout
      // (~180s) while the context lock is held, freezing the session.
      try {
        const result = await Promise.race([
          mcpPage.waitForEventsAfterAction(async () => {
            await mcpPage.pptrPage.evaluate(() => {
              setTimeout(() => confirm('blocked?'), 0);
            });
          }),
          // Comfortably above WaitForHelper.#stableDomTimeout (3s): the call
          // should return well within this once the dialog is detected.
          new Promise<'stalled'>(resolve =>
            setTimeout(() => resolve('stalled'), 5_000),
          ),
        ]);

        if (result === 'stalled') {
          assert.fail(
            'stalled because a dialog was shown; would time out with ProtocolError',
          );
        }
        // The dialog was detected but not handled (no handleDialog was passed).
        assert.strictEqual(result.dialogHandled, false);
        // The dialog is still open and recorded, so the next blockedByDialog tool
        // correctly refuses to run.
        assert.throws(() => mcpPage.throwIfDialogOpen());
      } finally {
        await mcpPage.getDialog()?.dismiss();
      }
    });
  });

  it('awaits navigation when action takes longer than expectNavigationIn', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-initial', html`<main>initial</main>`);
      server.addHtmlRoute('/nav-target', html`<main>navigated</main>`);
      const startUrl = server.getRoute('/nav-initial');
      const url = server.getRoute('/nav-target');
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(startUrl);

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          // Simulate an action that takes longer than expectNavigationIn (300ms)
          // before triggering the navigation.
          await new Promise(resolve => setTimeout(resolve, 600));
          await mcpPage.pptrPage.evaluate(targetUrl => {
            location.href = targetUrl;
          }, url);
        },
        {waitForStableDom: false, expectNavigationIn: 300},
      );

      assert.strictEqual(result.navigatedToUrl, url);
    });
  });

  it('does not hang when an iframe navigates', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/iframe-src', html`<p>iframe</p>`);
      server.addHtmlRoute('/iframe-target', html`<p>iframe navigated</p>`);
      const iframeSrc = server.getRoute('/iframe-src');
      const iframeTarget = server.getRoute('/iframe-target');
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.setContent(
        html`<iframe
          id="subframe"
          src="${iframeSrc}"
        ></iframe>`,
      );

      const startTime = Date.now();
      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(targetUrl => {
            const frame = document.querySelector('iframe');
            if (!frame) {
              throw new Error('iframe not found');
            }
            frame.src = targetUrl;
          }, iframeTarget);
        },
        {waitForStableDom: false, expectNavigationIn: 50, timeout: 2000},
      );

      const elapsed = Date.now() - startTime;
      assert(
        elapsed < 1500,
        `Took ${elapsed}ms; should not hang waiting for iframe`,
      );
      assert.strictEqual(result.navigatedToUrl, undefined);
    });
  });

  it('awaits a new document when preceded by same-document navigation', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-start', html`<main>start</main>`);
      server.addHtmlRoute('/nav-target-2', html`<main>navigated 2</main>`);
      const startUrl = server.getRoute('/nav-start');
      const targetUrl = server.getRoute('/nav-target-2');
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(startUrl);

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(url => {
            history.pushState({}, '', '/intermediate-state');
            location.href = url;
          }, targetUrl);
        },
        {waitForStableDom: false, expectNavigationIn: 1000},
      );

      assert.strictEqual(result.navigatedToUrl, targetUrl);
      assert.strictEqual(result.sameDocument, false);
    });
  });

  it('captures a reload that keeps the URL', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-reload', html`<main>reload</main>`);
      const url = server.getRoute('/nav-reload');
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(url);

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(() => {
            setTimeout(() => location.reload(), 0);
          });
        },
        {waitForStableDom: false, expectNavigationIn: 1000},
      );

      assert.strictEqual(result.navigatedToUrl, url);
      assert.strictEqual(result.sameDocument, false);
    });
  });

  it('treats a history navigation back to another document as a new document', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-back-start', html`<main>start</main>`);
      server.addHtmlRoute('/nav-back-next', html`<main>next</main>`);
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(server.getRoute('/nav-back-start'));
      await mcpPage.pptrPage.goto(server.getRoute('/nav-back-next'));

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(() => {
            setTimeout(() => history.back(), 0);
          });
        },
        {waitForStableDom: false, expectNavigationIn: 1000},
      );

      assert.strictEqual(result.sameDocument, false);
    });
  });

  it('captures navigatedToUrl and sameDocument for same-document navigation alone', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-start-push', html`<main>start push</main>`);
      server.addHtmlRoute('/same-doc-target', html`<main>target</main>`);
      const startUrl = server.getRoute('/nav-start-push');
      const targetUrl = server.getRoute('/same-doc-target');
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(startUrl);

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(url => {
            history.pushState({}, '', url);
          }, targetUrl);
        },
        {waitForStableDom: false},
      );

      assert.strictEqual(result.navigatedToUrl, targetUrl);
      assert.strictEqual(result.sameDocument, true);
    });
  });

  it('does not capture navigatedToUrl for same-document navigation to the same URL', async () => {
    await withMcpContext(async (response, context) => {
      server.addHtmlRoute('/nav-replace', html`<main>replace</main>`);
      const mcpPage = context.getSelectedMcpPage();
      await mcpPage.pptrPage.goto(server.getRoute('/nav-replace'));

      const result = await mcpPage.waitForEventsAfterAction(
        async () => {
          await mcpPage.pptrPage.evaluate(() => {
            history.replaceState({}, '', location.href);
          });
        },
        {waitForStableDom: false},
      );

      assert.strictEqual(result.navigatedToUrl, undefined);
    });
  });
});
