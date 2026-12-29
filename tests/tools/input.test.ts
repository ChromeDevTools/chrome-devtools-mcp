// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {McpResponse} from '../../src/McpResponse.js';
import {TextSnapshot} from '../../src/TextSnapshot.js';
import {Target, TimeoutError} from '../../src/third_party/browser.js';
import {zod} from '../../src/third_party/index.js';
import {
  click,
  hover,
  fill,
  drag,
  fillForm,
  uploadFile,
  pressKey,
  clickAt,
  typeText,
} from '../../src/tools/input.js';
import {
  createHandlerMocks,
  createMockDialog,
  createMockElementHandle,
  createMockServerConfig,
} from '../mocks.js';
import {serverHooks} from '../server.js';
import {
  createTempFile,
  html,
  withMcpContext,
  getTextContent,
} from '../utils.js';

describe('input', () => {
  const server = serverHooks();

  describe('click', () => {
    it('clicks', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button onclick="this.innerText = 'clicked';">test</button>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await click(args).handler(
          {
            params: {
              uid: '1_1',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully clicked on the element',
        );
        assert.ok(response.includeSnapshot);
        assert.ok(await page.$('text/clicked'));
      });
    });
    it('double clicks', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button ondblclick="this.innerText = 'dblclicked';"
            >test</button
          >`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await click(args).handler(
          {
            params: {
              uid: '1_1',
              dblClick: true,
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully double clicked on the element',
        );
        assert.ok(response.includeSnapshot);
        assert.ok(await page.$('text/dblclicked'));
      });
    });
    it('waits for navigation', async () => {
      const resolveNavigation = Promise.withResolvers<void>();
      server.addHtmlRoute(
        '/link',
        html`<a href="/navigated">Navigate page</a>`,
      );
      server.addRoute('/navigated', async (_req, res) => {
        await resolveNavigation.promise;
        res.write(html`<main>I was navigated</main>`);
        res.end();
      });

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.goto(server.getRoute('/link'));
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        const clickPromise = click(args).handler(
          {
            params: {
              uid: '1_1',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        const [t1, t2] = await Promise.all([
          clickPromise.then(() => Date.now()),
          new Promise<number>(res => {
            setTimeout(() => {
              resolveNavigation.resolve();
              res(Date.now());
            }, 300);
          }),
        ]);

        assert(t1 > t2, 'Waited for navigation');
      });
    });

    it('reports the new URL when click triggers a navigation', async () => {
      server.addHtmlRoute(
        '/start',
        html`<a href="/after-click">Navigate page</a>`,
      );
      server.addHtmlRoute('/after-click', html`<main>arrived</main>`);

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.goto(server.getRoute('/start'));
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await click(args).handler(
          {
            params: {
              uid: '1_2',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        const result = await response.handle(context);
        const textContent = getTextContent(result.content[0]);
        const expectedUrl = server.getRoute('/after-click');
        assert.ok(
          textContent.includes(`Page navigated to ${expectedUrl}.`),
          `Expected response to mention navigation to ${expectedUrl}, got: ${textContent}`,
        );
      });
    });

    it('does not report navigation when click does not navigate', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button onclick="this.innerText = 'clicked';">test</button>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await click(args).handler(
          {
            params: {
              uid: '1_1',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        const result = await response.handle(context);
        const textContent = getTextContent(result.content[0]);
        assert.ok(
          !textContent.includes('Page navigated to '),
          `Did not expect a navigation line, got: ${textContent}`,
        );
      });
    });

    it('waits for stable DOM', async () => {
      server.addHtmlRoute(
        '/unstable',
        html`
          <button>Click to change to see time</button>
          <script>
            const button = document.querySelector('button');
            button.addEventListener('click', () => {
              setTimeout(() => {
                button.textContent = Date.now();
              }, 50);
            });
          </script>
        `,
      );
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.goto(server.getRoute('/unstable'));
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        const handlerResolveTime = await click(args)
          .handler(
            {
              params: {
                uid: '1_1',
              },
              page: context.getSelectedMcpPage(),
            },
            response,
            context,
          )
          .then(() => Date.now());
        const buttonChangeTime = await page.evaluate(() => {
          const button = document.querySelector('button');
          return Number(button?.textContent);
        });

        assert(handlerResolveTime > buttonChangeTime, 'Waited for navigation');
      });
    });

    it('does not include snapshot by default', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await click(args).handler(
        {
          params: {
            uid: '1_1',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.click,
        sinon.match({
          button: 'left',
          count: 1,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked on the element',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('includes snapshot if includeSnapshot is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.click,
        sinon.match({
          button: 'left',
          count: 1,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked on the element',
      );
      sinon.assert.calledOnce(response.includeSnapshot);
    });

    it('right clicks on an element', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            button: 'right',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.click,
        sinon.match({
          button: 'right',
          count: 1,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully right clicked on the element',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('middle clicks on an element', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            button: 'middle',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.click,
        sinon.match({
          button: 'middle',
          count: 1,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully middle clicked on the element',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('does not use native select option shortcut on right click', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.getAXNodeByUid.returns({
        id: '1_1',
        role: 'option',
        name: 'two',
        children: [],
        elementHandle: async () => null,
      });

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            button: 'right',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.notCalled(handle.evaluateHandle);
      sinon.assert.calledOnceWithMatch(
        locator.click,
        sinon.match({
          button: 'right',
          count: 1,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
    });

    it('triggers contextmenu event on right click', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button
            oncontextmenu="event.preventDefault(); this.innerText = 'rightclicked';"
            >test</button
          >`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await click(args).handler(
          {
            params: {
              uid: '1_1',
              button: 'right',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully right clicked on the element',
        );
        assert.ok(await page.$('text/rightclicked'));
      });
    });

    it('validates button parameter', () => {
      const {args} = createHandlerMocks();
      const schema = zod.object(click(args).schema);
      assert.strictEqual(
        schema.safeParse({pageId: 1, uid: '1_1'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, uid: '1_1', button: 'left'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, uid: '1_1', button: 'right'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, uid: '1_1', button: 'middle'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, uid: '1_1', button: 'back'}).success,
        false,
      );
    });

    it('selects a collapsed native select option by option uid', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<select onchange="document.body.dataset.selected = this.value">
            <option value="v1">one</option>
            <option value="v2">two</option>
          </select>`,
        );
        const mcpPage = context.getSelectedMcpPage();
        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);
        const optionNode = [...mcpPage.textSnapshot.idToNode.values()].find(
          node => node.role === 'option' && node.name === 'two',
        );
        assert.ok(optionNode);

        await click(args).handler(
          {
            params: {
              uid: optionNode.id,
            },
            page: mcpPage,
          },
          response,
          context,
        );

        assert.strictEqual(
          response.responseLines[0],
          'Successfully clicked on the element',
        );
        assert.deepStrictEqual(
          await page.evaluate(() => {
            const select = document.querySelector('select');
            return {
              selectedValue: select?.value,
              changeEventValue: document.body.dataset.selected,
            };
          }),
          {
            selectedValue: 'v2',
            changeEventValue: 'v2',
          },
        );
      });
    });

    it('selects a collapsed native optgroup option by option uid', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<select onchange="document.body.dataset.selected = this.value">
            <optgroup label="Numbers">
              <option value="v1">one</option>
              <option value="v2">two</option>
            </optgroup>
          </select>`,
        );
        const mcpPage = context.getSelectedMcpPage();
        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);
        const optionNode = [...mcpPage.textSnapshot.idToNode.values()].find(
          node => node.role === 'option' && node.name === 'two',
        );
        assert.ok(optionNode);

        await click(args).handler(
          {
            params: {
              uid: optionNode.id,
            },
            page: mcpPage,
          },
          response,
          context,
        );

        assert.strictEqual(
          response.responseLines[0],
          'Successfully clicked on the element',
        );
        assert.deepStrictEqual(
          await page.evaluate(() => {
            const select = document.querySelector('select');
            return {
              selectedValue: select?.value,
              changeEventValue: document.body.dataset.selected,
            };
          }),
          {
            selectedValue: 'v2',
            changeEventValue: 'v2',
          },
        );
      });
    });

    it('clicks custom ARIA option elements through the normal click path', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<div role="listbox">
            <div
              role="option"
              tabindex="0"
              onclick="document.body.dataset.clicked = this.textContent.trim()"
            >
              custom two
            </div>
          </div>`,
        );
        const mcpPage = context.getSelectedMcpPage();
        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);
        const optionNode = [...mcpPage.textSnapshot.idToNode.values()].find(
          node => node.role === 'option' && node.name === 'custom two',
        );
        assert.ok(optionNode);

        await click(args).handler(
          {
            params: {
              uid: optionNode.id,
            },
            page: mcpPage,
          },
          response,
          context,
        );

        assert.strictEqual(
          response.responseLines[0],
          'Successfully clicked on the element',
        );
        assert.strictEqual(
          await page.evaluate(() => document.body.dataset.clicked),
          'custom two',
        );
      });
    });

    it('does not fail when the click opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      locator.click.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Are you sure?'}));

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was clicked and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('does not fail when the double click opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      locator.click.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Are you sure?'}));

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            dblClick: true,
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was double clicked and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('does not fail when the right click opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      locator.click.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Context?'}));

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            button: 'right',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was right clicked and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('waits for network idle with the scaled navigation timeout when waitForNetworkIdle is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultNavigationTimeout.returns(15_000);
      page.pptrPage.waitForNetworkIdle.resolves();

      await click(args).handler(
        {
          params: {
            uid: '1_1',
            waitForNetworkIdle: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithMatch(
        page.pptrPage.waitForNetworkIdle,
        sinon.match({
          idleTime: 500,
          timeout: 15_000,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked on the element',
      );
    });

    it('does not call waitForNetworkIdle when omitted', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await click(args).handler(
        {params: {uid: '1_1'}, page},
        response,
        context,
      );

      sinon.assert.notCalled(page.pptrPage.waitForNetworkIdle);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked on the element',
      );
    });

    it('ignores TimeoutError from waitForNetworkIdle and succeeds', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultNavigationTimeout.returns(5000);
      page.pptrPage.waitForNetworkIdle.rejects(
        new TimeoutError('Timed out waiting for network idle'),
      );

      await click(args).handler(
        {params: {uid: '1_1', waitForNetworkIdle: true}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked on the element',
      );
    });

    it('rethrows non-timeout errors from waitForNetworkIdle', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultNavigationTimeout.returns(5000);
      page.pptrPage.waitForNetworkIdle.rejects(new Error('Target closed'));

      await assert.rejects(
        click(args).handler(
          {params: {uid: '1_1', waitForNetworkIdle: true}, page},
          response,
          context,
        ),
        /Target closed/,
      );
      sinon.assert.notCalled(response.appendResponseLine);
    });

    it('aborts waitForNetworkIdle when a dialog opens', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultNavigationTimeout.returns(5000);
      page.pptrPage.waitForNetworkIdle.returns(new Promise(() => {}));
      page.waitForEventsAfterAction.callsFake(async fn => {
        const controller = new AbortController();
        page.getDialog.returns(createMockDialog({message: 'Alert!'}));
        controller.abort(new Error('Action interrupted by a dialog'));
        await fn(controller.signal);
        return {};
      });

      await click(args).handler(
        {params: {uid: '1_1', waitForNetworkIdle: true}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was clicked and it opened a dialog.',
      );
    });

    it('rejects clicking an element occluded by an overlay', async () => {
      await withMcpContext(async (response, context, args) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        page.setDefaultTimeout(500);
        await page.setContent(html`
          <button
            id="target"
            onclick="this.dataset.clicked = 'true'"
          >
            Target
          </button>
          <div
            id="overlay"
            style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5);"
            onclick="this.dataset.clicked = 'true'"
          >
            Blocking overlay
          </div>
        `);
        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);
        const buttonUid = [...mcpPage.textSnapshot.idToNode.values()].find(
          node => node.role === 'button' && node.name === 'Target',
        )?.id;
        assert.ok(buttonUid);

        await assert.rejects(
          click(args).handler(
            {params: {uid: buttonUid}, page: mcpPage},
            response,
            context,
          ),
          /Failed to interact with the element with uid .* The element did not become interactive within the configured timeout/,
        );
        const targetClicked = await page.evaluate(
          () => document.getElementById('target')?.dataset.clicked,
        );
        assert.strictEqual(targetClicked, undefined);
      });
    });
  });

  describe('hover', () => {
    it('hovers', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await hover(args).handler(
        {
          params: {
            uid: '1_1',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.hover,
        sinon.match({
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully hovered over the element',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('includes snapshot if includeSnapshot is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);

      await hover(args).handler(
        {
          params: {
            uid: '1_1',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithMatch(
        locator.hover,
        sinon.match({
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully hovered over the element',
      );
      sinon.assert.calledOnce(response.includeSnapshot);
    });

    it('hovers at the coordinates of an occluded element without triggering target mouseenter', async () => {
      await withMcpContext(async (response, context, args) => {
        const mcpPage = context.getSelectedMcpPage();
        const page = mcpPage.pptrPage;
        await page.setContent(html`
          <button
            id="target"
            onmouseenter="this.dataset.hovered = 'true'"
          >
            Target
          </button>
          <div
            id="overlay"
            style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5);"
            onmouseenter="this.dataset.hovered = 'true'"
          >
            Blocking overlay
          </div>
        `);
        mcpPage.textSnapshot = await TextSnapshot.create(mcpPage);
        const buttonUid = [...mcpPage.textSnapshot.idToNode.values()].find(
          node => node.role === 'button' && node.name === 'Target',
        )?.id;
        assert.ok(buttonUid);

        await hover(args).handler(
          {params: {uid: buttonUid}, page: mcpPage},
          response,
          context,
        );
        const states = await page.evaluate(() => ({
          target: document.getElementById('target')?.dataset.hovered,
          overlay: document.getElementById('overlay')?.dataset.hovered,
        }));
        assert.strictEqual(states.target, undefined);
        assert.strictEqual(states.overlay, 'true');
      });
    });

    it('does not fail when the hover opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      locator.hover.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Hovered!'}));

      await hover(args).handler(
        {
          params: {
            uid: '1_1',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was hovered and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });
  });

  describe('click_at', () => {
    it('clicks at coordinates', async () => {
      const {page, context, response, args} = createHandlerMocks();
      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
          },
          page,
        },
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.mouse.click, 50, 50, {
        button: 'left',
        count: 1,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully clicked at the coordinates',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('double clicks at coordinates', async () => {
      const {page, context, response, args} = createHandlerMocks();
      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
            dblClick: true,
          },
          page,
        },
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.mouse.click, 50, 50, {
        button: 'left',
        count: 2,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully double clicked at the coordinates',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('right clicks at coordinates', async () => {
      const {page, context, response, args} = createHandlerMocks();
      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
            button: 'right',
          },
          page,
        },
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.mouse.click, 50, 50, {
        button: 'right',
        count: 1,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully right clicked at the coordinates',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('middle clicks at coordinates', async () => {
      const {page, context, response, args} = createHandlerMocks();
      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
            button: 'middle',
          },
          page,
        },
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.mouse.click, 50, 50, {
        button: 'middle',
        count: 1,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully middle clicked at the coordinates',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('includes snapshot if includeSnapshot is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.mouse.click, 50, 50, {
        button: 'left',
        count: 1,
      });
      sinon.assert.calledOnce(response.includeSnapshot);
    });

    it('does not fail when a right click at coordinates opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.mouse.click.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Context!'}));

      await clickAt(args).handler(
        {
          params: {
            x: 50,
            y: 50,
            button: 'right',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The right click at the coordinates opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('validates button parameter', () => {
      const {args} = createHandlerMocks();
      const schema = zod.object(clickAt(args).schema);
      assert.strictEqual(
        schema.safeParse({pageId: 1, x: 10, y: 20}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, x: 10, y: 20, button: 'left'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, x: 10, y: 20, button: 'right'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, x: 10, y: 20, button: 'middle'}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({pageId: 1, x: 10, y: 20, button: 'back'}).success,
        false,
      );
    });

    it('returns when the click opens a dialog', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage();
        await page.pptrPage.setContent(
          html`<button
            style="position: fixed; left: 0; top: 0; width: 100px; height: 100px;"
            onclick="alert('clicked')"
            >alert</button
          >`,
        );

        await clickAt(args).handler(
          {params: {x: 50, y: 50}, page},
          response,
          context,
        );

        assert.deepStrictEqual(response.responseLines, [
          'The click at the coordinates opened a dialog.',
        ]);
        assert.strictEqual(page.getDialog()?.message(), 'clicked');
        await page.getDialog()?.dismiss();
      });
    });
  });

  describe('fill', () => {
    it('fills out an input', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<input />`);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'test',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        assert.ok(response.includeSnapshot);
        assert.ok(await page.$('text/test'));
      });
    });

    it('fills out a select by text', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<select
            ><option value="v1">one</option
            ><option value="v2">two</option></select
          >`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'two',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        assert.ok(response.includeSnapshot);
        const selectedValue = await page.evaluate(
          () => document.querySelector('select')?.value,
        );
        assert.strictEqual(selectedValue, 'v2');
      });
    });

    it('reports why filling out a select failed', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<select
            ><option value="v1">one</option
            ><option value="v2">two</option></select
          >`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await assert.rejects(
          () =>
            fill(args).handler(
              {
                params: {
                  // Options are matched by their text, not their value.
                  uid: '1_1',
                  value: 'v2',
                },
                page: context.getSelectedMcpPage(),
              },
              response,
              context,
            ),
          {
            message:
              'Failed to interact with the element with uid 1_1. Could not find option with text "v2"',
          },
        );
      });
    });

    it('fills out a select option with an empty value by text', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<select
            ><option value="">none</option
            ><option
              value="v2"
              selected
              >two</option
            ></select
          >`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'none',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        const selectedValue = await page.evaluate(
          () => document.querySelector('select')?.value,
        );
        assert.strictEqual(selectedValue, '');
      });
    });

    it('fills out a textarea marked as combobox', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<textarea role="combobox"></textarea>`);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: '1',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        assert.ok(response.includeSnapshot);
        assert.ok(
          await page.evaluate(() => {
            return document.body.querySelector('textarea')?.value === '1';
          }),
        );
      });
    });

    it('fills out a textarea with long text', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<textarea></textarea>`);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        page.setDefaultTimeout(1000);
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: '1'.repeat(3000),
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        assert.ok(response.includeSnapshot);
        assert.ok(
          await page.evaluate(() => {
            return (
              document.body.querySelector('textarea')?.value.length === 3_000
            );
          }),
        );
      });
    });

    it('types text', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<textarea></textarea>`);
        await page.click('textarea');
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await typeText(args).handler(
          {
            params: {
              text: 'test',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(response.responseLines[0], 'Typed text "test"');
        assert.strictEqual(
          await page.evaluate(() => {
            return document.body.querySelector('textarea')?.value;
          }),
          'test',
        );
      });
    });

    it('types text with submit key', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<textarea></textarea>`);
        await page.click('textarea');
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await typeText(args).handler(
          {
            params: {
              text: 'test',
              submitKey: 'Tab',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          'Typed text "test + Tab"',
        );
        assert.strictEqual(
          await page.evaluate(() => {
            return document.body.querySelector('textarea')?.value;
          }),
          'test',
        );
        assert.ok(
          await page.evaluate(() => {
            return (
              document.body.querySelector('textarea') !== document.activeElement
            );
          }),
        );
      });
    });

    it('returns when typing opens a dialog', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage();
        await page.pptrPage.setContent(
          html`<input
            onkeydown="if (event.key === 'Enter') alert('submitted')"
          />`,
        );
        await page.pptrPage.focus('input');

        await typeText(args).handler(
          {params: {text: 'test', submitKey: 'Enter'}, page},
          response,
          context,
        );

        assert.deepStrictEqual(response.responseLines, [
          'Typing text "test + Enter" opened a dialog.',
        ]);
        assert.strictEqual(page.getDialog()?.message(), 'submitted');
        await page.getDialog()?.dismiss();
      });
    });

    it('reproduction: fill isolation', async () => {
      await withMcpContext(async (_response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<form>
            <input
              id="email"
              value="user@test.com"
            />
            <input
              id="password"
              type="password"
            />
          </form>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        // Fill email
        const response1 = new McpResponse(createMockServerConfig(args));
        await fill(args).handler(
          {
            params: {
              uid: '1_2', // email input
              value: 'new@test.com',
            },
            page: context.getSelectedMcpPage(),
          },
          response1,
          context,
        );
        assert.strictEqual(
          response1.responseLines[0],
          'Successfully filled out the element',
        );

        // Fill password
        const response2 = new McpResponse(createMockServerConfig(args));
        await fill(args).handler(
          {
            params: {
              uid: '1_3', // password input
              value: 'secret',
            },
            page: context.getSelectedMcpPage(),
          },
          response2,
          context,
        );
        assert.strictEqual(
          response2.responseLines[0],
          'Successfully filled out the element',
        );

        // Verify values
        const values = await page.evaluate(() => {
          return {
            email: (document.getElementById('email') as HTMLInputElement).value,
            password: (document.getElementById('password') as HTMLInputElement)
              .value,
          };
        });

        assert.strictEqual(
          values.email,
          'new@test.com',
          'Email should be updated correctly',
        );
        assert.strictEqual(
          values.password,
          'secret',
          'Password should be updated correctly',
        );
      });
    });

    it('toggles checkboxes', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<input
            type="checkbox"
            id="cb"
          />`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        // Check it
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'true',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the element',
        );
        assert.ok(response.includeSnapshot);
        let isChecked = await page.$eval(
          '#cb',
          el => (el as HTMLInputElement).checked,
        );
        assert.strictEqual(isChecked, true);

        // Uncheck it
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'false',
            },
            page: context.getSelectedMcpPage(),
          },
          new McpResponse(createMockServerConfig(args)),
          context,
        );

        isChecked = await page.$eval(
          '#cb',
          el => (el as HTMLInputElement).checked,
        );
        assert.strictEqual(isChecked, false);
      });
    });

    it('toggles switches', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`
          <div
            role="switch"
            aria-checked="false"
            id="sw"
            style="width: 20px; height: 20px; background: blue;"
            onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')"
          >
            switch
          </div>
        `);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        // Turn it on
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'true',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        let swChecked = await page.$eval(
          '#sw',
          el => el.getAttribute('aria-checked') === 'true',
        );
        assert.strictEqual(swChecked, true);

        // Turn it off
        await fill(args).handler(
          {
            params: {
              uid: '1_1',
              value: 'false',
            },
            page: context.getSelectedMcpPage(),
          },
          new McpResponse(createMockServerConfig(args)),
          context,
        );

        swChecked = await page.$eval(
          '#sw',
          el => el.getAttribute('aria-checked') === 'true',
        );
        assert.strictEqual(swChecked, false);
      });
    });

    it('selects radio buttons', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`
          <input
            type="radio"
            name="group1"
            id="r1"
            checked
          />
          <input
            type="radio"
            name="group1"
            id="r2"
          />
        `);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        // Initial state
        let r1Checked = await page.$eval(
          '#r1',
          el => (el as HTMLInputElement).checked,
        );
        let r2Checked = await page.$eval(
          '#r2',
          el => (el as HTMLInputElement).checked,
        );
        assert.strictEqual(r1Checked, true);
        assert.strictEqual(r2Checked, false);

        // Fill second radio with true
        await fill(args).handler(
          {
            params: {
              uid: '1_2',
              value: 'true',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        r1Checked = await page.$eval(
          '#r1',
          el => (el as HTMLInputElement).checked,
        );
        r2Checked = await page.$eval(
          '#r2',
          el => (el as HTMLInputElement).checked,
        );
        assert.strictEqual(r1Checked, false);
        assert.strictEqual(r2Checked, true);
      });
    });

    it('reports failure when the locator rejects a fill', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      locator.fill.rejects(new TimeoutError('Timed out'));

      await assert.rejects(
        fill(args).handler(
          {
            params: {uid: '1_1', value: 'changed', includeSnapshot: true},
            page,
          },
          response,
          context,
        ),
        {
          message:
            'Failed to interact with the element with uid 1_1. ' +
            'The element did not become interactive within the configured timeout.',
        },
      );

      sinon.assert.calledOnceWithExactly(locator.setTimeout, 5070);
      sinon.assert.calledOnceWithMatch(
        locator.fill,
        'changed',
        sinon.match({signal: sinon.match.instanceOf(AbortSignal)}),
      );
      sinon.assert.notCalled(response.appendResponseLine);
      sinon.assert.notCalled(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('does not fail when filling opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      locator.fill.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Invalid input'}));

      await fill(args).handler(
        {
          params: {
            uid: '1_1',
            value: 'test',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was filled out and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('submits with Enter and merges wait results when submit is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      const target1 = sinon.createStubInstance(Target);
      const target2 = sinon.createStubInstance(Target);
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      page.pptrPage.keyboard.press.resolves();
      page.waitForEventsAfterAction.onFirstCall().callsFake(async fn => {
        await fn(new AbortController().signal);
        return {
          navigatedToUrl: 'https://example.com/step1',
          sameDocument: false,
          openedPages: new Set([target1]),
          dialogHandled: false,
        };
      });
      page.waitForEventsAfterAction.onSecondCall().callsFake(async fn => {
        await fn(new AbortController().signal);
        return {
          navigatedToUrl: 'https://example.com/results#done',
          sameDocument: true,
          openedPages: new Set([target2]),
          dialogHandled: true,
        };
      });

      await fill(args).handler(
        {
          params: {
            uid: '1_1',
            value: 'query',
            submit: true,
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.pptrPage.keyboard.press, 'Enter');
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully filled out and submitted the element',
      );
      sinon.assert.calledOnceWithExactly(response.attachWaitForResult, {
        navigatedToUrl: 'https://example.com/results#done',
        sameDocument: false,
        openedPages: new Set([target1, target2]),
        dialogHandled: true,
      });
      sinon.assert.calledOnceWithExactly(response.includeSnapshot);
    });

    it('skips Enter when filling opens a dialog before submit', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      page.getDialog.returns(createMockDialog({message: 'Check?'}));

      await fill(args).handler(
        {
          params: {
            uid: '1_1',
            value: 'query',
            submit: true,
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.notCalled(page.pptrPage.keyboard.press);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was filled out and it opened a dialog.',
      );
      sinon.assert.calledOnce(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('reports dialog when submitting with Enter opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      page.getDialog.onFirstCall().returns(undefined);
      page.getDialog.returns(createMockDialog({message: 'Confirm submit?'}));
      page.waitForEventsAfterAction
        .onSecondCall()
        .rejects(new Error('Action interrupted by a dialog'));

      await fill(args).handler(
        {
          params: {
            uid: '1_1',
            value: 'query',
            submit: true,
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was filled out and submitting opened a dialog.',
      );
      sinon.assert.calledOnce(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });
  });

  describe('drags', () => {
    it('drags one element onto another', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<div
              role="button"
              id="drag"
              draggable="true"
              >drag me</div
            >
            <div
              id="drop"
              aria-label="drop"
              style="width: 100px; height: 100px; border: 1px solid black;"
              ondrop="this.innerText = 'dropped';"
            >
            </div>
            <script>
              drag.addEventListener('dragstart', event => {
                event.dataTransfer.setData('text/plain', event.target.id);
              });
              drop.addEventListener('dragover', event => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
              });
              drop.addEventListener('drop', event => {
                event.preventDefault();
                const data = event.dataTransfer.getData('text/plain');
                event.target.appendChild(document.getElementById(data));
              });
            </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await drag(args).handler(
          {
            params: {
              from_uid: '1_1',
              to_uid: '1_2',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.ok(response.includeSnapshot);
        assert.strictEqual(
          response.responseLines[0],
          'Successfully dragged an element',
        );
        assert.ok(await page.$('text/dropped'));
      });
    });

    it('returns when the drop opens a dialog', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage();
        await page.pptrPage.setContent(
          html`<div
              role="button"
              draggable="true"
              >drag me</div
            >
            <div
              aria-label="drop"
              style="width: 100px; height: 100px; border: 1px solid black;"
              ondragover="event.preventDefault();"
              ondrop="event.preventDefault(); alert('dropped');"
            ></div>`,
        );
        page.textSnapshot = await TextSnapshot.create(page);

        await drag(args).handler(
          {params: {from_uid: '1_1', to_uid: '1_2'}, page},
          response,
          context,
        );

        assert.deepStrictEqual(response.responseLines, [
          'The element was dragged and it opened a dialog.',
        ]);
        assert.strictEqual(page.getDialog()?.message(), 'dropped');
        await page.getDialog()?.dismiss();
      });
    });

    it('calls drag and drop on the element handles and includes snapshot', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const fromHandle = createMockElementHandle().handle;
      const toHandle = createMockElementHandle().handle;
      page.getElementByUid.withArgs('1_1').resolves(fromHandle);
      page.getElementByUid.withArgs('1_2').resolves(toHandle);

      await drag(args).handler(
        {
          params: {
            from_uid: '1_1',
            to_uid: '1_2',
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledTwice(page.getElementByUid);
      sinon.assert.calledWithExactly(page.getElementByUid.firstCall, '1_1');
      sinon.assert.calledWithExactly(page.getElementByUid.secondCall, '1_2');
      sinon.assert.calledOnceWithExactly(fromHandle.drag, toHandle);
      sinon.assert.calledOnceWithMatch(
        toHandle.drop,
        sinon.match.same(fromHandle),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Successfully dragged an element',
      );
      sinon.assert.calledOnce(response.includeSnapshot);
    });
  });

  describe('fill form', () => {
    it('stops when the locator rejects a form value', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      locator.fill.rejects(new TimeoutError('Timed out'));

      await assert.rejects(
        fillForm(args).handler(
          {
            params: {
              elements: [
                {uid: '1_1', value: 'abc'},
                {uid: '1_2', value: 'next'},
              ],
              includeSnapshot: true,
            },
            page,
          },
          response,
          context,
        ),
        {
          message:
            'Failed to interact with the element with uid 1_1. ' +
            'The element did not become interactive within the configured timeout.',
        },
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithExactly(locator.setTimeout, 5030);
      sinon.assert.calledOnceWithMatch(
        locator.fill,
        'abc',
        sinon.match({signal: sinon.match.instanceOf(AbortSignal)}),
      );
      sinon.assert.notCalled(response.appendResponseLine);
      sinon.assert.notCalled(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('successfully fills out the form', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<form>
            <label
              >username<input
                name="username"
                type="text"
            /></label>
            <label
              >email<input
                name="email"
                type="text"
            /></label>
            <input
              type="submit"
              value="Submit"
            />
          </form>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fillForm(args).handler(
          {
            params: {
              elements: [
                {
                  uid: '1_3',
                  value: 'test',
                },
                {
                  uid: '1_5',
                  value: 'test2',
                },
              ],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.ok(response.includeSnapshot);
        assert.strictEqual(
          response.responseLines[0],
          'Successfully filled out the form',
        );
        assert.deepStrictEqual(
          await page.evaluate(() => {
            return [
              // @ts-expect-error missing types
              document.querySelector('input[name=username]').value,
              // @ts-expect-error missing types
              document.querySelector('input[name=email]').value,
            ];
          }),
          ['test', 'test2'],
        );
      });
    });

    it('fill_form handles checkboxes', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<input
              name="username"
              type="text"
            /><input
              name="cb"
              type="checkbox"
            />`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await fillForm(args).handler(
          {
            params: {
              elements: [
                {
                  uid: '1_1',
                  value: 'test',
                },
                {
                  uid: '1_2',
                  value: 'true',
                },
              ],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          await page.evaluate(() => {
            // @ts-expect-error missing types
            return document.querySelector('input[name=username]').value;
          }),
          'test',
        );
        assert.strictEqual(
          await page.evaluate(() => {
            // @ts-expect-error missing types
            return document.querySelector('input[name=cb]').checked;
          }),
          true,
        );
      });
    });

    it('stops filling remaining elements when an element opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      locator.fill.rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Confirm input'}));

      await fillForm(args).handler(
        {
          params: {
            elements: [
              {
                uid: '1_1',
                value: 'first',
              },
              {
                uid: '1_2',
                value: 'second',
              },
            ],
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnce(page.waitForEventsAfterAction);
      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Filling out the element with uid 1_1 opened a dialog. The remaining elements were not filled out.',
      );
      sinon.assert.notCalled(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('does not mention remaining elements when the last element opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      locator.fill.onFirstCall().resolves();
      locator.fill.onSecondCall().rejects(new Error('Timed out'));
      page.getDialog.returns(createMockDialog({message: 'Confirm input'}));

      await fillForm(args).handler(
        {
          params: {
            elements: [
              {
                uid: '1_1',
                value: 'first',
              },
              {
                uid: '1_2',
                value: 'second',
              },
            ],
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnce(page.waitForEventsAfterAction);
      sinon.assert.calledTwice(page.getElementByUid);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Filling out the element with uid 1_2 opened a dialog.',
      );
      sinon.assert.notCalled(response.attachWaitForResult);
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('stops before advancing to the next element when signal aborts as locator.fill resolves', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      page.pptrPage.getDefaultTimeout.returns(5000);
      page.getDialog.returns(createMockDialog({message: 'Confirm input'}));
      page.waitForEventsAfterAction.callsFake(async action => {
        const abortController = new AbortController();
        locator.fill.callsFake(async () => {
          abortController.abort(new Error('Action interrupted by a dialog'));
        });
        await action(abortController.signal);
        return {};
      });

      await fillForm(args).handler(
        {
          params: {
            elements: [
              {
                uid: '1_1',
                value: 'first',
              },
              {
                uid: '1_2',
                value: 'second',
              },
            ],
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Filling out the element with uid 1_1 opened a dialog. The remaining elements were not filled out.',
      );
    });
  });

  describe('uploadFile', () => {
    it('uploads a file to a file input', async () => {
      using testFile = createTempFile('test file content', 'test.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<form>
            <input
              type="file"
              id="file-input"
            />
          </form>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await uploadFile(args).handler(
          {
            params: {
              uid: '1_2',
              filePaths: [testFile.path],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.ok(response.includeSnapshot);
        assert.strictEqual(
          response.responseLines[0],
          `File uploaded from ${testFile.path}.`,
        );
      });
    });

    it('uploads multiple files to a file input', async () => {
      using firstFile = createTempFile('first file content', 'first.txt');
      using secondFile = createTempFile('second file content', 'second.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<form>
            <input
              type="file"
              id="file-input"
              multiple
            />
          </form>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await uploadFile(args).handler(
          {
            params: {
              uid: '1_2',
              filePaths: [firstFile.path, secondFile.path],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          `File uploaded from ${firstFile.path}, ${secondFile.path}.`,
        );
        const uploadedFileNames = await page.$eval('#file-input', el => {
          const input = el as HTMLInputElement;
          return Array.from(input.files ?? []).map(file => file.name);
        });
        assert.deepStrictEqual(uploadedFileNames, ['first.txt', 'second.txt']);
      });
    });

    it('uploads a file when clicking an element opens a file uploader', async () => {
      using testFile = createTempFile('test file content', 'test.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button id="file-chooser-button">Upload file</button>
            <input
              type="file"
              id="file-input"
              style="display: none;"
            />
            <script>
              document
                .getElementById('file-chooser-button')
                .addEventListener('click', () => {
                  document.getElementById('file-input').click();
                });
            </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await uploadFile(args).handler(
          {
            params: {
              uid: '1_1',
              filePaths: [testFile.path],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.ok(response.includeSnapshot);
        assert.strictEqual(
          response.responseLines[0],
          `File uploaded from ${testFile.path}.`,
        );
        const uploadedFileName = await page.$eval('#file-input', el => {
          const input = el as HTMLInputElement;
          return input.files?.[0]?.name;
        });
        assert.strictEqual(uploadedFileName, 'test.txt');
      });
    });

    it('uploads multiple files when clicking an element opens a multi-file uploader', async () => {
      using firstFile = createTempFile('first file content', 'first.txt');
      using secondFile = createTempFile('second file content', 'second.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button id="file-chooser-button">Upload files</button>
            <input
              type="file"
              id="file-input"
              multiple
              style="display: none;"
            />
            <script>
              document
                .getElementById('file-chooser-button')
                .addEventListener('click', () => {
                  document.getElementById('file-input').click();
                });
            </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await uploadFile(args).handler(
          {
            params: {
              uid: '1_1',
              filePaths: [firstFile.path, secondFile.path],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        assert.strictEqual(
          response.responseLines[0],
          `File uploaded from ${firstFile.path}, ${secondFile.path}.`,
        );
        const uploadedFileNames = await page.$eval('#file-input', el => {
          const input = el as HTMLInputElement;
          return Array.from(input.files ?? []).map(file => file.name);
        });
        assert.deepStrictEqual(uploadedFileNames, ['first.txt', 'second.txt']);
      });
    });

    it('throws an error if multiple files are uploaded through an element that opens a single-file uploader', async () => {
      using firstFile = createTempFile('first file content', 'first.txt');
      using secondFile = createTempFile('second file content', 'second.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<button id="file-chooser-button">Upload file</button>
            <input
              type="file"
              id="file-input"
              style="display: none;"
            />
            <script>
              document
                .getElementById('file-chooser-button')
                .addEventListener('click', () => {
                  document.getElementById('file-input').click();
                });
            </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        await assert.rejects(
          uploadFile(args).handler(
            {
              params: {
                uid: '1_1',
                filePaths: [firstFile.path, secondFile.path],
              },
              page: context.getSelectedMcpPage(),
            },
            response,
            context,
          ),
          {
            message:
              'Multiple file uploads only work with <input type=file multiple>',
          },
        );
        const uploadedFileCount = await page.$eval('#file-input', el => {
          const input = el as HTMLInputElement;
          return input.files?.length ?? 0;
        });
        assert.strictEqual(uploadedFileCount, 0);
      });
    });

    it('throws an error if the element is not a file input and does not open a file chooser', async () => {
      using testFile = createTempFile('test file content', 'test.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(html`<div>Not a file input</div>`);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        await assert.rejects(
          uploadFile(args).handler(
            {
              params: {
                uid: '1_1',
                filePaths: [testFile.path],
              },
              page: context.getSelectedMcpPage(),
            },
            response,
            context,
          ),
          {
            message:
              'Failed to upload file. The element could not accept the file directly, and clicking it did not trigger a file chooser.',
          },
        );

        assert.strictEqual(response.responseLines.length, 0);
        assert.strictEqual(response.snapshotParams, undefined);
      });
    });

    it('throws an error without opening a file chooser if multiple files are uploaded to an input without multiple attribute', async () => {
      using firstFile = createTempFile('first file content', 'first.txt');
      using secondFile = createTempFile('second file content', 'second.txt');

      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<form>
            <input
              type="file"
              id="file-input"
            />
          </form>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        const waitForFileChooser = sinon.spy(page, 'waitForFileChooser');
        await assert.rejects(
          uploadFile(args).handler(
            {
              params: {
                uid: '1_2',
                filePaths: [firstFile.path, secondFile.path],
              },
              page: context.getSelectedMcpPage(),
            },
            response,
            context,
          ),
          {
            message:
              'Multiple file uploads only work with <input type=file multiple>',
          },
        );
        sinon.assert.notCalled(waitForFileChooser);
      });
    });

    it('attaches wait result after uploading a file', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      handle.uploadFile.resolves();
      page.getElementByUid.resolves(handle);
      const waitResult = {
        navigatedToUrl: 'https://example.com/done',
        sameDocument: false,
      };
      page.waitForEventsAfterAction.callsFake(async fn => {
        await fn(new AbortController().signal);
        return waitResult;
      });

      await uploadFile(args).handler(
        {
          params: {
            uid: '1_1',
            filePaths: ['/tmp/a.txt'],
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(handle.uploadFile, '/tmp/a.txt');
      sinon.assert.calledOnceWithExactly(
        response.attachWaitForResult,
        waitResult,
      );
      sinon.assert.calledOnceWithExactly(response.includeSnapshot);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'File uploaded from /tmp/a.txt.',
      );
    });

    it('reports a click-triggered dialog when proxy click opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle, locator} = createMockElementHandle();
      handle.uploadFile.rejects(new Error('Not a file input'));
      page.pptrPage.waitForFileChooser.returns(new Promise(() => {}));
      locator.click.callsFake(async () => {
        page.getDialog.returns(createMockDialog({message: 'Allow?'}));
        throw new Error('Action interrupted by a dialog');
      });
      page.getElementByUid.resolves(handle);

      await uploadFile(args).handler(
        {
          params: {
            uid: '1_1',
            filePaths: ['/tmp/a.txt'],
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithMatch(
        page.pptrPage.waitForFileChooser,
        sinon.match({
          timeout: 3000,
          signal: sinon.match.instanceOf(AbortSignal),
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The element was clicked to upload a file and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });

    it('reports an upload-triggered dialog when direct upload opens a dialog', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      handle.uploadFile.callsFake(async () => {
        page.getDialog.returns(createMockDialog({message: 'Uploaded!'}));
        throw new Error('Action interrupted by a dialog');
      });
      page.getElementByUid.resolves(handle);

      await uploadFile(args).handler(
        {
          params: {
            uid: '1_1',
            filePaths: ['/tmp/a.txt'],
            includeSnapshot: true,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'File uploaded from /tmp/a.txt and it opened a dialog.',
      );
      sinon.assert.notCalled(response.includeSnapshot);
    });
  });

  describe('press_key', () => {
    it('processes press_key', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<script>
            logs = [];
            document.addEventListener('keydown', e => logs.push('d' + e.key));
            document.addEventListener('keyup', e => logs.push('u' + e.key));
          </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        await pressKey(args).handler(
          {
            params: {
              key: ['C', 'Control', 'Shift'],
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(
          response.responseLines[0],
          'Successfully pressed key: Control+Shift+C',
        );
        assert.deepStrictEqual(await page.evaluate('logs'), [
          'dControl',
          'dShift',
          'dC',
          'uC',
          'uShift',
          'uControl',
        ]);
      });
    });

    it('returns when the key press opens a dialog', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage();
        await page.pptrPage.setContent(
          html`<input
            onkeydown="if (event.key === 'Enter') alert('pressed')"
            onkeyup="if (event.key === 'Shift') this.dataset.released = 'true'"
          />`,
        );
        await page.pptrPage.focus('input');

        await pressKey(args).handler(
          {params: {key: ['Enter', 'Shift']}, page},
          response,
          context,
        );

        assert.deepStrictEqual(response.responseLines, [
          'Pressing the key Shift+Enter opened a dialog.',
        ]);
        assert.strictEqual(page.getDialog()?.message(), 'pressed');
        await page.getDialog()?.dismiss();
        // The held modifier is still released once the dialog is closed.
        await page.pptrPage.waitForSelector('input[data-released="true"]');
      });
    });

    it('parses valid keys and rejects invalid keys in press_key and type_text schemas', () => {
      const {args} = createHandlerMocks();
      const pressKeySchema = zod.object(pressKey(args).schema);
      assert.deepStrictEqual(
        pressKeySchema.safeParse({pageId: 1, key: 'Control+Shift+C'}),
        {
          success: true,
          data: {
            pageId: 1,
            key: ['C', 'Control', 'Shift'],
          },
        },
      );
      const invalidPressKey = pressKeySchema.safeParse({
        pageId: 1,
        key: 'NotAKey',
      });
      assert.strictEqual(invalidPressKey.success, false);
      assert.match(
        invalidPressKey.error.issues[0].message,
        /^NotAKey is invalid\. Valid keys are: /,
      );

      const typeTextSchema = zod.object(typeText(args).schema);
      assert.deepStrictEqual(
        typeTextSchema.safeParse({
          pageId: 1,
          text: 'hello',
          submitKey: 'Enter',
        }),
        {
          success: true,
          data: {
            pageId: 1,
            text: 'hello',
            submitKey: 'Enter',
          },
        },
      );
      assert.deepStrictEqual(
        typeTextSchema.safeParse({pageId: 1, text: 'hello', submitKey: ''}),
        {
          success: true,
          data: {
            pageId: 1,
            text: 'hello',
            submitKey: undefined,
          },
        },
      );
      const invalidSubmitKey = typeTextSchema.safeParse({
        pageId: 1,
        text: 'hello',
        submitKey: 'NotAKey',
      });
      assert.strictEqual(invalidSubmitKey.success, false);
      assert.match(
        invalidSubmitKey.error.issues[0].message,
        /^NotAKey is invalid\. Valid keys are: /,
      );
    });

    it('releases held modifiers when the main key press fails', async () => {
      await withMcpContext(async (response, context, args) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(
          html`<script>
            logs = [];
            document.addEventListener('keydown', e => logs.push('d' + e.key));
            document.addEventListener('keyup', e => logs.push('u' + e.key));
          </script>`,
        );
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );

        // Simulate the main key press failing mid-sequence (e.g. a CDP
        // hiccup) after the modifiers have already been pressed down.
        const pressStub = sinon
          .stub(page.keyboard, 'press')
          .throws(new Error('injected press failure'));

        try {
          await assert.rejects(
            pressKey(args).handler(
              {
                params: {
                  key: ['C', 'Control', 'Shift'],
                },
                page: context.getSelectedMcpPage(),
              },
              response,
              context,
            ),
          );
        } finally {
          pressStub.restore();
        }

        // The modifiers were pressed down; both must be released even though
        // the main key press threw, otherwise the browser is left with the
        // modifiers logically stuck down.
        assert.deepStrictEqual(await page.evaluate('logs'), [
          'dControl',
          'dShift',
          'uShift',
          'uControl',
        ]);
      });
    });
  });
});
