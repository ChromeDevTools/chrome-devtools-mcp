// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {TargetType, type Protocol} from '../../src/third_party/browser.js';
import {WaitForHelper} from '../../src/utils/WaitForHelper.js';
import {
  createMockDialog,
  createMockPuppeteerPage,
  createMockPuppeteerTarget,
} from '../mocks.js';
import {serverHooks} from '../server.js';
import {html, withMcpContext} from '../utils.js';

describe('WaitForHelper', () => {
  const server = serverHooks();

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
