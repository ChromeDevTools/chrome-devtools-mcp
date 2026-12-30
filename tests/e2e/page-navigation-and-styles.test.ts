// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import type {McpPage} from '../../src/McpPage.js';
import {TextSnapshot} from '../../src/TextSnapshot.js';
import {DevTools} from '../../src/third_party/browser.js';
import {serverHooks} from '../server.js';
import {html, withMcpContext} from '../utils.js';

describe('McpPage', () => {
  function getUidForNode(mcpPage: McpPage, matcher: string): string {
    const textSnapshot = mcpPage.textSnapshot;
    if (!textSnapshot) {
      throw new Error('No textSnapshot on mcpPage');
    }
    for (const [uid, node] of textSnapshot.idToNode) {
      if (node.name?.includes(matcher)) {
        return uid;
      }
    }
    throw new Error(`Target element "${matcher}" not found in snapshot`);
  }
  describe('network collection with redirects', () => {
    const server = serverHooks();

    it('collects real browser requests across server-side and client-side redirects', async () => {
      server.addRoute('/redirect', async (_req, res) => {
        res.writeHead(302, {
          Location: server.getRoute('/redirected'),
        });
        res.end();
      });

      server.addHtmlRoute(
        '/redirected',
        html`<script>
          document.location.href = '/redirected-page';
        </script>`,
      );

      server.addHtmlRoute('/redirected-page', html`<main>Redirected</main>`);

      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.setUpNetworkCollectorForTesting();
        const page = mcpPage.pptrPage;

        await page.goto(server.getRoute('/redirect'), {
          waitUntil: 'networkidle0',
        });

        const requests = mcpPage.getNetworkRequests(true);
        const urls = requests.map(req => req.url());

        assert.ok(urls.some(url => url.includes('/redirect')));
        assert.ok(urls.some(url => url.includes('/redirected')));
        assert.ok(urls.some(url => url.includes('/redirected-page')));
      });
    });
  });

  describe('waitForTextOnPage()', () => {
    it('finds text on the page', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        await page.setContent(
          html`<main><span>Hello</span><span> </span><div>World</div></main>`,
        );

        const element = await mcpPage.waitForTextOnPage(['Hello']);
        assert.ok(element);
      });
    });

    it('works with any-match array', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        await page.setContent(
          html`<main><span>Status</span><div>Error</div></main>`,
        );

        const element = await mcpPage.waitForTextOnPage(['Complete', 'Error']);
        assert.ok(element);
      });
    });

    it('works with any-match array when element shows up later', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        const waitPromise = mcpPage.waitForTextOnPage(['Complete', 'Error']);

        await page.setContent(
          html`<main
            ><span>Hello</span><span> </span><div>Complete</div></main
          >`,
        );

        const element = await waitPromise;
        assert.ok(element);
      });
    });

    it('works with element that shows up later', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        const waitPromise = mcpPage.waitForTextOnPage(['Hello World']);

        await page.setContent(
          html`<main><span>Hello</span><span> </span><div>World</div></main>`,
        );

        const element = await waitPromise;
        assert.ok(element);
      });
    });

    it('works with aria elements', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        await page.setContent(
          html`<main><h1>Header</h1><div>Text</div></main>`,
        );

        const element = await mcpPage.waitForTextOnPage(['Header']);
        assert.ok(element);
      });
    });

    it('works with iframe content', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;

        await page.setContent(
          html`<h1>Top level</h1>
            <iframe srcdoc="<p>Hello iframe</p>"></iframe>`,
        );

        const element = await mcpPage.waitForTextOnPage(['Hello iframe']);
        assert.ok(element);
      });
    });

    it('preserves default matching for hidden DOM text', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent(
          '<p style="display:none">Saved successfully</p>',
        );

        const element = await mcpPage.waitForTextOnPage(
          ['Saved successfully'],
          {timeout: 500},
        );
        assert.ok(element);
      });
    });

    it('waits for hidden text to become visible when requested', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        await page.setContent(
          '<p id="saved" style="display:none">Saved successfully</p>',
        );

        await page.evaluate(() => {
          setTimeout(() => {
            const el = document.getElementById('saved');
            if (el) {
              el.style.display = 'block';
            }
          }, 250);
        });
        const element = await mcpPage.waitForTextOnPage(
          ['Saved successfully'],
          {timeout: 1500, visible: true},
        );
        assert.ok(element);
      });
    });

    it('times out when visible text never appears', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent(
          '<p style="display:none">Saved successfully</p>',
        );

        await assert.rejects(
          mcpPage.waitForTextOnPage(['Saved successfully'], {
            timeout: 300,
            visible: true,
          }),
          /Timed out/,
        );
      });
    });

    it('visible text remains immediately matchable when requested', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent('<p>Visible from the start</p>');
        assert.ok(
          await mcpPage.waitForTextOnPage(['Visible from the start'], {
            timeout: 500,
            visible: true,
          }),
        );
      });
    });

    it('finds text in an iframe attached while waiting', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        await page.setContent('<main>Waiting for the frame</main>');

        const listenersBefore = page.listenerCount('frameattached');
        const waitPromise = mcpPage.waitForTextOnPage(
          ['Arrived in a late iframe'],
          {timeout: 1500},
        );
        await page.evaluate(() => {
          const frame = document.createElement('iframe');
          frame.srcdoc = '<p>Arrived in a late iframe</p>';
          document.body.appendChild(frame);
        });

        const element = await waitPromise;
        assert.ok(element);
        assert.strictEqual(
          page.listenerCount('frameattached'),
          listenersBefore,
        );
      });
    });

    it('cleans the frame listener after a timed out wait', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        await page.setContent('<main>No matching text</main>');

        const listenersBefore = page.listenerCount('frameattached');
        await assert.rejects(
          mcpPage.waitForTextOnPage(['Text that never appears'], {
            timeout: 250,
          }),
        );
        assert.strictEqual(
          page.listenerCount('frameattached'),
          listenersBefore,
        );
      });
    });

    it('matches text with line breaks in HTML source', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent('<p>Order\n    confirmed</p>');

        const element = await mcpPage.waitForTextOnPage(['Order confirmed']);
        assert.ok(element);
      });
    });

    it('matches text with repeated spaces in HTML source', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent('<p>Multi   spaced    words</p>');

        const element = await mcpPage.waitForTextOnPage(['Multi spaced words']);
        assert.ok(element);
      });
    });

    it('times out on hidden text with line breaks when visible is true', async () => {
      await withMcpContext(async (_response, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.setContent(
          '<p style="display:none">Order\n    confirmed</p>',
        );

        await assert.rejects(
          mcpPage.waitForTextOnPage(['Order confirmed'], {
            timeout: 300,
            visible: true,
          }),
          /Timed out/,
        );
      });
    });
  });

  describe('getCssStylesForUid()', () => {
    const server = serverHooks();

    function getSelectors(
      matchedStyles: DevTools.CSSMatchedStyles.CSSMatchedStyles,
    ): string[] {
      const styles = matchedStyles.nodeStyles();
      assert.ok(styles.length > 0);
      const selectors: string[] = [];
      for (const s of styles) {
        if (s.parentRule instanceof DevTools.CSSRule.CSSStyleRule) {
          selectors.push(s.parentRule.selectorText());
        }
      }
      return selectors;
    }

    async function getStylesAndSelectorsForUid(
      uid: string,
      mcpPage: McpPage,
    ): Promise<{
      selectors: string[];
      computedStyles: ReadonlyMap<string, string>;
    }> {
      const {matchedStyles, computedStyles} =
        await mcpPage.getCssStylesForUid(uid);
      assert.ok(matchedStyles);
      assert.ok(computedStyles);
      return {selectors: getSelectors(matchedStyles), computedStyles};
    }

    it('retrieves matched and computed styles across elements, shadow roots, and iframes', async () => {
      server.addHtmlRoute(
        '/iframe_content.html',
        html`
          <style>
            .frame-btn {
              background-color: purple;
              color: white;
            }
          </style>
          <button
            id="iframe-btn"
            class="frame-btn"
            >Iframe Button</button
          >
        `,
      );
      server.addHtmlRoute(
        '/styles_combined_test.html',
        html`
          <style>
            .btn-primary {
              color: blue;
              font-size: 14px;
            }
            #my-button {
              color: green;
            }
          </style>
          <button
            id="my-button"
            class="btn-primary"
            style="font-size: 16px; padding: 8px;"
          >
            Click Me
          </button>
          <div id="open-host"></div>
          <div id="closed-host"></div>
          <iframe
            id="child-frame"
            src="/iframe_content.html"
          ></iframe>
          <script>
            const openHost = document.getElementById('open-host');
            const openRoot = openHost.attachShadow({mode: 'open'});
            openRoot.innerHTML = \`
              <style>
                .shadow-btn-open {
                  color: rgb(100, 200, 50);
                }
              </style>
              <button class="shadow-btn-open">Open Shadow Button</button>
            \`;

            const closedHost = document.getElementById('closed-host');
            const closedRoot = closedHost.attachShadow({mode: 'closed'});
            closedRoot.innerHTML = \`
              <style>
                .shadow-btn-closed {
                  color: rgb(200, 50, 100);
                }
              </style>
              <button class="shadow-btn-closed">Closed Shadow Button</button>
            \`;
          </script>
        `,
      );

      await withMcpContext(async (_, context) => {
        const mcpPage = context.getSelectedMcpPage();
        await mcpPage.pptrPage.goto(
          server.getRoute('/styles_combined_test.html'),
        );
        const frame = await mcpPage.pptrPage.waitForFrame(
          f => f.url() === server.getRoute('/iframe_content.html'),
        );
        if (!frame) {
          throw new Error('Child frame not found');
        }
        await frame.waitForSelector('#iframe-btn');

        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);

        // 1. Regular element
        {
          const uid = getUidForNode(mcpPage, 'Click Me');
          const {matchedStyles, computedStyles} =
            await mcpPage.getCssStylesForUid(uid);
          assert.ok(computedStyles);
          const inlineStyle = matchedStyles
            .nodeStyles()
            .find(s => s.type === DevTools.CSSStyleDeclaration.Type.Inline);
          assert.ok(inlineStyle);
          const selectors = getSelectors(matchedStyles);
          assert.ok(selectors.includes('#my-button'));
          assert.ok(selectors.includes('.btn-primary'));
          assert.strictEqual(computedStyles.get('color'), 'rgb(0, 128, 0)');
          assert.strictEqual(computedStyles.get('font-size'), '16px');
          assert.strictEqual(computedStyles.get('padding-top'), '8px');
        }

        // 2. Open shadow root
        {
          const uid = getUidForNode(mcpPage, 'Open Shadow Button');
          const {selectors, computedStyles} = await getStylesAndSelectorsForUid(
            uid,
            mcpPage,
          );
          assert.ok(selectors.includes('.shadow-btn-open'));
          assert.strictEqual(computedStyles.get('color'), 'rgb(100, 200, 50)');
        }

        // 3. Closed shadow root
        {
          const uid = getUidForNode(mcpPage, 'Closed Shadow Button');
          const {selectors, computedStyles} = await getStylesAndSelectorsForUid(
            uid,
            mcpPage,
          );
          assert.ok(selectors.includes('.shadow-btn-closed'));
          assert.strictEqual(computedStyles.get('color'), 'rgb(200, 50, 100)');
        }

        // 4. Iframe
        {
          const uid = getUidForNode(mcpPage, 'Iframe Button');
          const {selectors, computedStyles} = await getStylesAndSelectorsForUid(
            uid,
            mcpPage,
          );
          assert.ok(selectors.includes('.frame-btn'));
          assert.strictEqual(computedStyles.get('color'), 'rgb(255, 255, 255)');
        }

        // 5. Fallback when getComputedStyle returns null
        {
          sinon
            .stub(DevTools.CSSModel.CSSModel.prototype, 'getComputedStyle')
            .resolves(null);
          const uid = getUidForNode(mcpPage, 'Click Me');
          const result = await mcpPage.getCssStylesForUid(uid);
          assert.ok(result.matchedStyles);
          assert.strictEqual(result.computedStyles, null);
        }
      });
    });
  });
});
