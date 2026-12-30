// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockDialog,
  createMockMcpPage,
  createMockParsedArguments,
} from '../../tests/mocks.js';
import {zod} from '../third_party/index.js';

import {
  listPages,
  newPage,
  closePage,
  selectPage,
  navigatePage,
  resizePage,
} from './pages.js';

describe('pages', () => {
  describe('list_pages', () => {
    it('list pages', async () => {
      const {context, response, args} = createHandlerMocks();

      await listPages(args).handler({params: {}}, response, context);

      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
      sinon.assert.calledOnceWithExactly(response.setListWebMcpTools);
    });
  });
  describe('new_page', () => {
    it('sets the selected page and response flags', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.newPage.resolves(page);

      await newPage(args).handler(
        {params: {url: 'https://example.com'}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(context.newPage, undefined, undefined);
      sinon.assert.calledOnceWithExactly(
        page.pptrPage.goto,
        'https://example.com',
        {
          timeout: undefined,
        },
      );
      sinon.assert.calledOnceWithExactly(response.setPage, page);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true, {
        onlyPageId: page.id,
      });
      sinon.assert.notCalled(response.includeSnapshot);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
      sinon.assert.calledOnceWithExactly(
        response.includeConsoleErrorsFrom,
        page,
      );
      sinon.assert.callOrder(
        response.includeConsoleErrorsFrom,
        page.pptrPage.goto,
      );
    });
    it('opens pages in the background when backgroundNewPages is set', async () => {
      const {page, context, response, args} = createHandlerMocks({
        backgroundNewPages: true,
      });
      context.newPage.resolves(page);

      await newPage(args).handler(
        {params: {url: 'https://example.com'}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(context.newPage, true, undefined);
    });
    it('keeps the isolated context when backgroundNewPages is set', async () => {
      const {page, context, response, args} = createHandlerMocks({
        backgroundNewPages: true,
      });
      context.newPage.resolves(page);

      await newPage(args).handler(
        {params: {url: 'https://example.com', isolatedContext: 'ctx'}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(context.newPage, true, 'ctx');
    });
    it('drops the background param from the schema when backgroundNewPages is set', () => {
      const {args} = createHandlerMocks({backgroundNewPages: true});
      const tool = newPage(args);
      assert.ok(!('background' in tool.schema));
      assert.match(tool.description, /background/);
      const {args: defaultArgs} = createHandlerMocks();
      assert.ok('background' in newPage(defaultArgs).schema);
    });
    it('passes background false through when backgroundNewPages is off', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.newPage.resolves(page);

      await newPage(args).handler(
        {params: {url: 'https://example.com', background: false}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(context.newPage, false, undefined);
    });
    it('closes the new tab and restores the selection when navigation fails', async () => {
      const {
        page: previousPage,
        context,
        response,
        args,
      } = createHandlerMocks();
      const page = createMockMcpPage();
      Object.defineProperty(page, 'id', {value: 2});
      context.newPage.resolves(page);
      const error = new Error('net::ERR_CONNECTION_REFUSED');
      page.pptrPage.goto.rejects(error);

      await assert.rejects(
        newPage(args).handler(
          {params: {url: 'https://example.com'}},
          response,
          context,
        ),
        error,
      );

      sinon.assert.calledOnceWithExactly(context.selectPage, previousPage);
      sinon.assert.calledOnceWithExactly(context.closePage, 2);
      sinon.assert.notCalled(response.setIncludePages);
    });
    it('rethrows the navigation error and lists pages when closing the tab fails', async () => {
      const {
        page: previousPage,
        context,
        response,
        args,
      } = createHandlerMocks();
      const page = createMockMcpPage();
      Object.defineProperty(page, 'id', {value: 2});
      context.newPage.resolves(page);
      const error = new Error('net::ERR_CONNECTION_REFUSED');
      page.pptrPage.goto.rejects(error);
      context.closePage.rejects(new Error('No page found'));

      await assert.rejects(
        newPage(args).handler(
          {params: {url: 'https://example.com'}},
          response,
          context,
        ),
        error,
      );

      sinon.assert.calledOnceWithExactly(context.selectPage, previousPage);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
    });
    it('keeps a dialog-blocked tab open and lists pages', async () => {
      const {context, response, args} = createHandlerMocks();
      const page = createMockMcpPage();
      context.newPage.resolves(page);
      const error = new Error('Navigation timeout of 1000 ms exceeded');
      page.pptrPage.goto.rejects(error);
      page.getDialog.returns(createMockDialog({message: 'blocked'}));

      await assert.rejects(
        newPage(args).handler(
          {params: {url: 'https://example.com', timeout: 1000}},
          response,
          context,
        ),
        error,
      );

      sinon.assert.notCalled(context.selectPage);
      sinon.assert.notCalled(context.closePage);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
    });
    it('throws when navigating to a javascript URL and javascriptEvaluation is false', async () => {
      const {context, response, args} = createHandlerMocks({
        javascriptEvaluation: false,
      });
      const tool = newPage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'javascript:alert(1)'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to javascript: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'data:text/html,<div>test</div>'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to data: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'vbscript:msgbox(1)'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to vbscript: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );

      sinon.assert.notCalled(context.newPage);
    });
    it('throws when navigating to a file URL and fileNavigations is false', async () => {
      const {context, response, args} = createHandlerMocks({
        fileNavigations: false,
      });
      const tool = newPage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'file:///etc/passwd'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to file: URLs is not allowed when --file-navigations is disabled.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'view-source:file:///etc/passwd'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to file: URLs is not allowed when --file-navigations is disabled.',
        },
      );

      sinon.assert.notCalled(context.newPage);
    });
    it('throws when URL does not parse with new URL', async () => {
      const {context, response, args} = createHandlerMocks();
      const tool = newPage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'not a valid url'}},
            response,
            context,
          );
        },
        {
          message:
            'Invalid URL: "not a valid url". URLs must be valid according to the URL standard.',
        },
      );

      sinon.assert.notCalled(context.newPage);
    });
    it('rejects chrome: and chrome-untrusted: URLs', async () => {
      const {context, response, args} = createHandlerMocks();
      const tool = newPage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'chrome://settings'}},
            response,
            context,
          );
        },
        {
          message: 'Navigating to chrome: URLs is not allowed.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'chrome-untrusted://terminal'}},
            response,
            context,
          );
        },
        {
          message: 'Navigating to chrome-untrusted: URLs is not allowed.',
        },
      );

      sinon.assert.notCalled(context.newPage);
    });
    it('rejects chrome-extension: URLs unless categoryExtensions is enabled', async () => {
      const {context, response, args} = createHandlerMocks();
      const tool = newPage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {params: {url: 'chrome-extension://abcdef/popup.html'}},
            response,
            context,
          );
        },
        {
          message:
            'Navigating to chrome-extension: URLs is not allowed without --categoryExtensions.',
        },
      );

      sinon.assert.notCalled(context.newPage);
    });
  });
  describe('close_page', () => {
    it('reports when closing a page stops and saves an active screencast', async () => {
      const {context, response, args} = createHandlerMocks();
      context.closePage.resolves({filePath: '/tmp/video.mp4'});

      await closePage(args).handler({params: {pageId: 2}}, response, context);

      sinon.assert.calledOnceWithExactly(context.closePage, 2);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'The screencast recording has been stopped and saved to /tmp/video.mp4.',
      );
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
    });

    it('warns when finalizing an active screencast fails during close_page', async () => {
      const {context, response, args} = createHandlerMocks();
      context.closePage.resolves({
        filePath: '/tmp/video.mp4',
        error: 'Target crashed',
      });

      await closePage(args).handler({params: {pageId: 2}}, response, context);

      sinon.assert.calledOnceWithExactly(context.closePage, 2);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Warning: failed to finalize the active screencast recording (/tmp/video.mp4) ' +
          'before closing page 2: Target crashed',
      );
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
    });

    it('warns instead of reporting success when screencast finalization error is empty', async () => {
      const {context, response, args} = createHandlerMocks();
      context.closePage.resolves({
        filePath: '/tmp/video.mp4',
        error: '',
      });

      await closePage(args).handler({params: {pageId: 2}}, response, context);

      sinon.assert.calledOnceWithExactly(context.closePage, 2);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Warning: failed to finalize the active screencast recording (/tmp/video.mp4) ' +
          'before closing page 2: ',
      );
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
    });
  });
  describe('select_page', () => {
    it('sets the selected page and response flags', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.getPageById.withArgs(1).returns(page);

      await selectPage(args).handler({params: {pageId: 1}}, response, context);

      sinon.assert.calledOnceWithExactly(page.init, {emulateFocus: true});
      sinon.assert.calledOnceWithExactly(context.selectPage, page);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true);
      sinon.assert.calledOnceWithExactly(
        response.setListThirdPartyDeveloperTools,
        {ignoreErrors: true},
      );
      sinon.assert.calledOnceWithExactly(response.setListWebMcpTools);
    });
  });
  describe('navigate_page', () => {
    it('throws when navigating to a file URL and fileNavigations is false', async () => {
      const {page, context, response, args} = createHandlerMocks({
        fileNavigations: false,
      });
      await assert.rejects(
        async () => {
          await navigatePage(args).handler(
            {
              params: {
                url: 'file:///etc/passwd',
                initScript: 'window.initScript = "completed"',
              },
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Navigating to file: URLs is not allowed when --file-navigations is disabled.',
        },
      );

      sinon.assert.notCalled(page.pptrPage.evaluateOnNewDocument);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('omits initScript from schema when javascriptEvaluation is false', () => {
      const defaultTool = navigatePage(createMockParsedArguments());
      assert.strictEqual('initScript' in defaultTool.schema, true);

      const disabledArgs = createMockParsedArguments({
        javascriptEvaluation: false,
      });
      const disabledTool = navigatePage(disabledArgs);
      assert.strictEqual('initScript' in disabledTool.schema, false);
    });

    it('throws when navigating to a javascript, data, or vbscript URL and javascriptEvaluation is false', async () => {
      const {page, context, response, args} = createHandlerMocks({
        javascriptEvaluation: false,
      });
      const tool = navigatePage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {
                url: 'javascript:alert(1)',
              },
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Navigating to javascript: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {
                url: 'data:text/html,<div>test</div>',
              },
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Navigating to data: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {
                url: 'vbscript:msgbox(1)',
              },
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Navigating to vbscript: URLs is not allowed when JavaScript evaluation is disabled.',
        },
      );

      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('throws when URL does not parse with new URL', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const tool = navigatePage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {
                url: 'not a valid url',
              },
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Invalid URL: "not a valid url". URLs must be valid according to the URL standard.',
        },
      );

      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('rejects chrome: and chrome-untrusted: URLs', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const tool = navigatePage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {url: 'chrome://settings'},
              page,
            },
            response,
            context,
          );
        },
        {
          message: 'Navigating to chrome: URLs is not allowed.',
        },
      );
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {url: 'chrome-untrusted://terminal'},
              page,
            },
            response,
            context,
          );
        },
        {
          message: 'Navigating to chrome-untrusted: URLs is not allowed.',
        },
      );

      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('rejects chrome-extension: URLs unless categoryExtensions is enabled', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const tool = navigatePage(args);
      await assert.rejects(
        async () => {
          await tool.handler(
            {
              params: {url: 'chrome-extension://abcdef/popup.html'},
              page,
            },
            response,
            context,
          );
        },
        {
          message:
            'Navigating to chrome-extension: URLs is not allowed without --categoryExtensions.',
        },
      );

      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('throws without running waitForEventsAfterAction when type is url and url is missing', async () => {
      const {page, context, response, args} = createHandlerMocks();

      await assert.rejects(
        navigatePage(args).handler(
          {
            params: {
              type: 'url',
              initScript: 'window.initScript = true',
            },
            page,
          },
          response,
          context,
        ),
        {
          message: 'A URL is required for navigation of type=url.',
        },
      );

      sinon.assert.notCalled(page.pptrPage.evaluateOnNewDocument);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('lets navigation errors reject out of waitForEventsAfterAction', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const error = new Error('Navigation timeout of 2000 ms exceeded');
      page.pptrPage.goto.rejects(error);
      let actionRejected: unknown;
      page.waitForEventsAfterAction.callsFake(async action => {
        try {
          await action(new AbortController().signal);
        } catch (err) {
          actionRejected = err;
          throw err;
        }
        return {};
      });

      await navigatePage(args).handler(
        {
          params: {url: 'https://example.com', timeout: 2000},
          page,
        },
        response,
        context,
      );

      assert.strictEqual(actionRejected, error);
      sinon.assert.calledOnceWithExactly(
        page.waitForEventsAfterAction,
        sinon.match.func,
        sinon.match({
          timeout: 2000,
          handleDialog: {beforeunload: 'accept'},
          onDialogHandled: sinon.match.func,
        }),
      );
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Unable to navigate in the selected page: Navigation timeout of 2000 ms exceeded.',
      );
      sinon.assert.notCalled(page.clearDialog);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true, {
        onlyPageId: page.id,
      });
    });

    it('reports a handled beforeunload dialog when navigation fails', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const error = new Error('Navigation timeout of 500 ms exceeded');
      page.pptrPage.reload.rejects(error);
      page.waitForEventsAfterAction.callsFake(async (action, options) => {
        options?.onDialogHandled?.();
        await action(new AbortController().signal);
        return {};
      });

      await navigatePage(args).handler(
        {
          params: {
            type: 'reload',
            handleBeforeUnload: 'dismiss',
            timeout: 500,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        page.waitForEventsAfterAction,
        sinon.match.func,
        sinon.match({
          timeout: 500,
          handleDialog: {beforeunload: 'dismiss'},
          onDialogHandled: sinon.match.func,
        }),
      );
      sinon.assert.calledTwice(response.appendResponseLine);
      sinon.assert.calledWithExactly(
        response.appendResponseLine.firstCall,
        'Unable to reload the selected page: Navigation timeout of 500 ms exceeded.',
      );
      sinon.assert.calledWithExactly(
        response.appendResponseLine.secondCall,
        'Dismissed a beforeunload dialog.',
      );
      sinon.assert.calledOnceWithExactly(page.clearDialog);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true, {
        onlyPageId: page.id,
      });
    });

    it('includes a snapshot when includeSnapshot is true', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.goto.resolves(null);
      page.waitForEventsAfterAction.callsFake(async action => {
        await action(new AbortController().signal);
        return {};
      });

      await navigatePage(args).handler(
        {
          params: {url: 'https://example.com', includeSnapshot: true},
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(response.includeSnapshot);
      sinon.assert.calledOnceWithExactly(response.setIncludePages, true, {
        onlyPageId: page.id,
      });
    });

    it('skips snapshot when navigation fails or a dialog is open', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.waitForEventsAfterAction.rejects(new Error('Navigation failed'));

      await navigatePage(args).handler(
        {
          params: {url: 'https://example.com', includeSnapshot: true},
          page,
        },
        response,
        context,
      );

      sinon.assert.notCalled(response.includeSnapshot);

      const dialogMocks = createHandlerMocks();
      dialogMocks.page.pptrPage.goto.resolves(null);
      dialogMocks.page.waitForEventsAfterAction.callsFake(async action => {
        await action(new AbortController().signal);
        return {};
      });
      dialogMocks.page.getDialog.returns(createMockDialog());

      await navigatePage(dialogMocks.args).handler(
        {
          params: {url: 'https://example.com', includeSnapshot: true},
          page: dialogMocks.page,
        },
        dialogMocks.response,
        dialogMocks.context,
      );

      sinon.assert.notCalled(dialogMocks.response.includeSnapshot);
    });
  });
  describe('resize', () => {
    it('rejects non-positive and fractional dimensions', () => {
      const {args} = createHandlerMocks();
      const {width, height} = resizePage(args).schema;
      const schema = zod.object({width, height});
      assert.strictEqual(
        schema.safeParse({width: 800, height: 600}).success,
        true,
      );
      for (const params of [
        {width: 0, height: 600},
        {width: 800, height: -1},
        {width: Number.POSITIVE_INFINITY, height: 600},
        {width: 800.5, height: 600},
        {width: 800, height: Number.NaN},
      ]) {
        assert.strictEqual(
          schema.safeParse(params).success,
          false,
          JSON.stringify(params),
        );
      }
    });
  });
});
