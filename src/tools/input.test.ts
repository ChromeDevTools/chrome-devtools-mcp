// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockDialog,
  createMockElementHandle,
} from '../../tests/mocks.js';
import {Target, TimeoutError} from '../third_party/browser.js';
import {zod} from '../third_party/index.js';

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
} from './input.js';

describe('input', () => {
  describe('click', () => {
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
  });
  describe('fill', () => {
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
  });
});
