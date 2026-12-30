// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createMockDialog,
  createMockPuppeteerPage,
  createMockPuppeteerTarget,
} from '../../tests/mocks.js';
import {TargetType, type Protocol} from '../third_party/browser.js';

import {WaitForHelper} from './WaitForHelper.js';

describe('WaitForHelper', () => {
  it('aborts the action signal when an unhandled dialog opens', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const helper = new WaitForHelper(pptrPage, 1, 1);

    await assert.rejects(
      helper.waitForEventsAfterAction(async signal => {
        const aborted = new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
        pptrPage.emit('dialog', createMockDialog({message: 'Alert!'}));
        await aborted;
      }),
      {
        message: 'Action interrupted by a dialog',
      },
    );
  });

  it('resolves timeout immediately when dialog aborts during an action that does not throw', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(async () => {
      pptrPage.emit('dialog', createMockDialog({message: 'Leave site?'}));
    });

    assert.strictEqual(result.dialogHandled, false);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('accepts a prompt with an empty response', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const dialog = createMockDialog({type: 'prompt'});
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        pptrPage.emit('dialog', dialog);
      },
      {handleDialog: '', expectNavigationIn: 0},
    );

    sinon.assert.calledOnceWithExactly(dialog.accept, '');
    assert.strictEqual(result.dialogHandled, true);
  });

  it('invokes onDialogHandled when a handled dialog opens before the action rejects', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const dialog = createMockDialog({type: 'beforeunload'});
    const onDialogHandled = sinon.stub();
    const error = new Error('Navigation timeout of 500 ms exceeded');
    const helper = new WaitForHelper(pptrPage, 1, 1);

    await assert.rejects(
      helper.waitForEventsAfterAction(
        async () => {
          pptrPage.emit('dialog', dialog);
          throw error;
        },
        {
          handleDialog: {beforeunload: 'dismiss'},
          onDialogHandled,
        },
      ),
      error,
    );

    sinon.assert.calledOnceWithExactly(dialog.dismiss);
    sinon.assert.calledOnceWithExactly(onDialogHandled);
    sinon.assert.notCalled(pptrPage.evaluateHandle);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('does not invoke onDialogHandled when a dialog is unhandled', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const dialog = createMockDialog({type: 'alert'});
    const onDialogHandled = sinon.stub();
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        pptrPage.emit('dialog', dialog);
      },
      {
        handleDialog: {beforeunload: 'dismiss'},
        onDialogHandled,
      },
    );

    assert.strictEqual(result.dialogHandled, false);
    sinon.assert.notCalled(dialog.accept);
    sinon.assert.notCalled(dialog.dismiss);
    sinon.assert.notCalled(onDialogHandled);
    sinon.assert.notCalled(pptrPage.evaluateHandle);
    assert.strictEqual(clock.countTimers(), 0);
  });

  it('aborts immediately when the action rejects after navigation starts', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const error = new Error('Navigation timeout of 500 ms exceeded');
    const helper = new WaitForHelper(pptrPage, 1, 1);

    await assert.rejects(
      helper.waitForEventsAfterAction(
        async () => {
          pptrPage.cdpSession.emit('Page.frameStartedNavigating', {
            frameId: pptrPage.mainFrameId,
            url: 'https://example.com/hang',
            loaderId: 'loader-1',
            navigationType: 'differentDocument',
          } satisfies Protocol.Page.FrameStartedNavigatingEvent);
          throw error;
        },
        {timeout: 500},
      ),
      error,
    );

    sinon.assert.calledOnceWithExactly(
      pptrPage.waitForNavigation,
      sinon.match({
        timeout: 0,
        signal: sinon.match
          .instanceOf(AbortSignal)
          .and(sinon.match({aborted: true})),
        ignoreSameDocumentNavigation: true,
      }),
    );
    sinon.assert.notCalled(pptrPage.evaluateHandle);
    assert.strictEqual(clock.countTimers(), 0);
    assert.strictEqual(
      pptrPage.cdpSession.listenerCount('Page.frameStartedNavigating'),
      0,
    );
    assert.strictEqual(
      pptrPage.cdpSession.listenerCount('Page.frameRequestedNavigation'),
      0,
    );
  });

  it('captures popup targets opened by the action', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const popupPage = createMockPuppeteerPage();
    const popupTarget = createMockPuppeteerTarget({page: popupPage});
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        assert.strictEqual(pptrPage.listenerCount('popup'), 1);
        pptrPage.emit('popup', popupPage);
      },
      {waitForStableDom: false, expectNavigationIn: 0},
    );

    assert.strictEqual(result.openedPages?.has(popupTarget), true);
    assert.strictEqual(pptrPage.listenerCount('popup'), 0);
  });

  it('normalizes popup targets to their tab parent', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const popupPage = createMockPuppeteerPage();
    const popupTabTarget = createMockPuppeteerTarget({
      page: popupPage,
      type: TargetType.TAB,
    });
    const popupPageTarget = createMockPuppeteerTarget({
      page: popupPage,
      type: TargetType.PAGE,
      parent: popupTabTarget,
    });
    popupPage.target.returns(popupPageTarget);
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        pptrPage.emit('popup', popupPage);
      },
      {waitForStableDom: false, expectNavigationIn: 0},
    );

    assert.strictEqual(result.openedPages?.has(popupTabTarget), true);
    assert.strictEqual(result.openedPages?.has(popupPageTarget), false);
    assert.strictEqual(pptrPage.listenerCount('popup'), 0);
  });

  it('reports a new document from the dedicated event and cleans the listener up', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        assert.strictEqual(
          pptrPage.listenerCount('framenavigatednewdocument'),
          1,
        );
        pptrPage.emit('framenavigatednewdocument', pptrPage.mainFrame());
      },
      {waitForStableDom: false, expectNavigationIn: 0},
    );

    assert.strictEqual(result.navigatedToUrl, 'https://example.com');
    assert.strictEqual(result.sameDocument, false);
    assert.strictEqual(pptrPage.listenerCount('framenavigatednewdocument'), 0);
  });

  it('ignores same-document navigations when reporting a new document', async () => {
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns('https://example.com');
    pptrPage.waitForNavigation.returns(Promise.withResolvers<null>().promise);
    const helper = new WaitForHelper(pptrPage, 1, 1);

    const result = await helper.waitForEventsAfterAction(
      async () => {
        pptrPage.emit('framenavigatedsamedocument', pptrPage.mainFrame());
      },
      {waitForStableDom: false, expectNavigationIn: 0},
    );

    assert.strictEqual(result.navigatedToUrl, undefined);
    assert.strictEqual(result.sameDocument, undefined);
  });
});
