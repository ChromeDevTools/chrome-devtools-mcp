// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {ParsedArguments} from '../config/mcp-options.js';
import type {CdpPage} from '../third_party/browser.js';
import {zod} from '../third_party/index.js';
import {getErrorMessage} from '../utils/errorHandling.js';
import {logger} from '../utils/logger.js';
import {validateUrl} from '../utils/url.js';

import {ToolCategory} from './categories.js';
import {
  CLOSE_PAGE_ERROR,
  type ContextPage,
  definePageTool,
  defineTool,
  type PageToolFactory,
  timeoutSchema,
  type ToolFactory,
} from './ToolDefinition.js';

export const listPages: ToolFactory = defineTool((args: ParsedArguments) => {
  return {
    name: 'list_pages',
    description: `Get a list of pages${args?.categoryExtensions ? ' including extension service workers' : ''} open in the browser.`,
    annotations: {
      category: ToolCategory.NAVIGATION,
      readOnlyHint: true,
    },
    schema: {},
    blockedByDialog: false,
    concurrency: 'exclusive',
    verifyFilesSchema: {},
    handler: async (_request, response) => {
      response.setIncludePages(true);
      response.setListThirdPartyDeveloperTools({ignoreErrors: true});
      response.setListWebMcpTools();
    },
  };
});

export const selectPage: ToolFactory = defineTool((args: ParsedArguments) => ({
  name: 'select_page',
  description: `Select a page as a context for future tool calls.`,
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: true,
  },
  schema: {
    pageId: zod
      .number()
      .describe(
        `The ID of the page to select. Call ${listPages(args).name} to get available pages.`,
      ),
    bringToFront: zod
      .boolean()
      .optional()
      .describe('Whether to focus the page and bring it to the top.'),
  },
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response, context) => {
    const page = context.getPageById(request.params.pageId);
    await page.init({emulateFocus: true});
    context.selectPage(page);
    response.setIncludePages(true);
    response.setListThirdPartyDeveloperTools({ignoreErrors: true});
    response.setListWebMcpTools();
    if (request.params.bringToFront) {
      await page.pptrPage.bringToFront();
    }
  },
}));

export const closePage: ToolFactory = defineTool(() => ({
  name: 'close_page',
  description: `Closes the page by its index. The last open page cannot be closed.`,
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
  },
  schema: {
    pageId: zod
      .number()
      .describe('The ID of the page to close. Call list_pages to list pages.'),
  },
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response, context) => {
    try {
      const stoppedScreencast = await context.closePage(request.params.pageId);
      if (stoppedScreencast?.error !== undefined) {
        response.appendResponseLine(
          `Warning: failed to finalize the active screencast recording (${stoppedScreencast.filePath}) ` +
            `before closing page ${request.params.pageId}: ${stoppedScreencast.error}`,
        );
      } else if (stoppedScreencast) {
        response.appendResponseLine(
          `The screencast recording has been stopped and saved to ${stoppedScreencast.filePath}.`,
        );
      }
    } catch (err) {
      if (err.message === CLOSE_PAGE_ERROR) {
        response.appendResponseLine(err.message);
      } else {
        throw err;
      }
    }
    response.setIncludePages(true);
    response.setListThirdPartyDeveloperTools({ignoreErrors: true});
  },
}));

export const newPage: ToolFactory = defineTool((args: ParsedArguments) => {
  return {
    name: 'new_page',
    description: `Open a new tab and load a URL. Use project URL if not specified otherwise.${
      args?.backgroundNewPages ? ' The tab always opens in the background.' : ''
    }`,
    annotations: {
      category: ToolCategory.NAVIGATION,
      readOnlyHint: false,
    },
    schema: {
      url: zod.string().describe('URL to load in a new page.'),
      // With --backgroundNewPages the server decides, so the model is not offered the choice.
      ...(args?.backgroundNewPages
        ? {}
        : {
            background: zod
              .boolean()
              .optional()
              .describe(
                'Whether to open the page in the background without bringing it to the front. Default is false (foreground).',
              ),
          }),
      isolatedContext: zod
        .string()
        .optional()
        .describe(
          'If specified, the page is created in an isolated browser context with the given name. ' +
            'Pages in the same browser context share cookies and storage. ' +
            'Pages in different browser contexts are fully isolated (useful for clean-slate testing of cookies and authentication).',
        ),
      includeSnapshot: zod
        .boolean()
        .optional()
        .describe(
          'Whether to include a snapshot in the response. Default is false.',
        ),
      ...timeoutSchema,
    },
    blockedByDialog: false,
    concurrency: 'exclusive',
    verifyFilesSchema: {},
    handler: async (request, response, context) => {
      validateUrl(request.params.url, {
        javascriptEvaluation: args?.javascriptEvaluation,
        categoryExtensions: args?.categoryExtensions,
        fileNavigations: args?.fileNavigations,
      });

      let previousPage: ContextPage | undefined;
      try {
        previousPage = context.getSelectedMcpPage();
      } catch {
        // Nothing is selected, so there is no selection to restore on failure.
      }
      const page = await context.newPage(
        args?.backgroundNewPages
          ? true
          : (request.params as {background?: boolean}).background,
        request.params.isolatedContext,
      );
      response.includeConsoleErrorsFrom(page);

      try {
        await page.waitForEventsAfterAction(
          async () => {
            await page.pptrPage.goto(request.params.url, {
              timeout: request.params.timeout,
            });
          },
          {timeout: request.params.timeout},
        );
      } catch (error) {
        // A dialog-blocked load stays open for handle_dialog. Otherwise cleanup is
        // best-effort: the navigation error is always what gets rethrown.
        if (page.getDialog()) {
          response.setIncludePages(true);
        } else {
          try {
            if (previousPage && !previousPage.isClosed()) {
              context.selectPage(previousPage);
            }
          } catch {
            // Keep the new tab selected.
          }
          try {
            await context.closePage(page.id);
          } catch {
            // The tab survived, so list pages to tell the caller its pageId.
            response.setIncludePages(true);
          }
        }
        throw error;
      }

      response.setPage(page);
      response.setIncludePages(true, {onlyPageId: page.id});
      if (request.params.includeSnapshot && !page.getDialog()) {
        response.includeSnapshot();
      }
      response.setListThirdPartyDeveloperTools({ignoreErrors: true});
    },
  };
});

const NAVIGATION_TYPES = ['url', 'back', 'forward', 'reload'] as const;

type NavigationType = (typeof NAVIGATION_TYPES)[number];

const NAVIGATION_ERROR_PREFIX: Record<NavigationType, string> = {
  url: 'Unable to navigate in the selected page',
  back: 'Unable to navigate back in the selected page',
  forward: 'Unable to navigate forward in the selected page',
  reload: 'Unable to reload the selected page',
};

type NavigationTarget =
  {type: 'url'; url: string} | {type: Exclude<NavigationType, 'url'>};

export const navigatePage: PageToolFactory = definePageTool(
  (args: ParsedArguments) => {
    return {
      name: 'navigate_page',
      description: `Go to a URL, or back, forward, or reload. Use project URL if not specified otherwise.`,
      annotations: {
        category: ToolCategory.NAVIGATION,
        readOnlyHint: false,
      },
      schema: {
        type: zod
          .enum(NAVIGATION_TYPES)
          .optional()
          .describe(
            'Navigate the page by URL, back or forward in history, or reload.',
          ),
        url: zod.string().optional().describe('Target URL (only type=url)'),
        ignoreCache: zod
          .boolean()
          .optional()
          .describe('Whether to ignore cache on reload.'),
        handleBeforeUnload: zod
          .enum(['accept', 'dismiss'])
          .optional()
          .describe(
            'Whether to auto accept or beforeunload dialogs triggered by this navigation. Default is accept.',
          ),
        ...(args?.javascriptEvaluation !== false
          ? {
              initScript: zod
                .string()
                .optional()
                .describe(
                  'A JavaScript script to be executed on each new document before any other scripts for the next navigation.',
                ),
            }
          : {}),
        includeSnapshot: zod
          .boolean()
          .optional()
          .describe(
            'Whether to include a snapshot in the response. Default is false.',
          ),
        ...timeoutSchema,
      },
      blockedByDialog: false,
      concurrency: 'page',
      verifyFilesSchema: {},
      handler: async (request, response) => {
        const page = request.page;
        const options = {
          timeout: request.params.timeout,
        };

        if (!request.params.type && !request.params.url) {
          throw new Error('Either URL or a type is required.');
        }

        const type = request.params.type ?? 'url';
        const url = request.params.url;

        if (url) {
          validateUrl(url, {
            javascriptEvaluation: args?.javascriptEvaluation,
            categoryExtensions: args?.categoryExtensions,
            fileNavigations: args?.fileNavigations,
          });
        }

        let target: NavigationTarget;
        if (type === 'url') {
          if (!url) {
            throw new Error('A URL is required for navigation of type=url.');
          }
          target = {type, url};
        } else {
          target = {type};
        }

        let initScriptId: string | undefined;
        if (request.params.initScript) {
          const {identifier} = await page.pptrPage.evaluateOnNewDocument(
            request.params.initScript,
          );
          initScriptId = identifier;
        }

        let navigationSucceeded = false;
        try {
          const action = request.params.handleBeforeUnload ?? 'accept';
          let dialogHandled = false;
          try {
            // Let navigation errors reject out of waitForEventsAfterAction so
            // WaitForHelper aborts instead of waiting again for the failed
            // navigation and for DOM stability.
            await page.waitForEventsAfterAction(
              async () => {
                switch (target.type) {
                  case 'url':
                    await page.pptrPage.goto(target.url, options);
                    response.appendResponseLine(
                      `Successfully navigated to ${target.url}.`,
                    );
                    break;
                  case 'back':
                    await page.pptrPage.goBack(options);
                    response.appendResponseLine(
                      `Successfully navigated back to ${page.pptrPage.url()}.`,
                    );
                    break;
                  case 'forward':
                    await page.pptrPage.goForward(options);
                    response.appendResponseLine(
                      `Successfully navigated forward to ${page.pptrPage.url()}.`,
                    );
                    break;
                  case 'reload':
                    await page.pptrPage.reload({
                      ...options,
                      ignoreCache: request.params.ignoreCache,
                    });
                    response.appendResponseLine(
                      `Successfully reloaded the page.`,
                    );
                    break;
                }
              },
              {
                timeout: request.params.timeout,
                handleDialog: {beforeunload: action},
                onDialogHandled: () => {
                  dialogHandled = true;
                },
              },
            );
            navigationSucceeded = true;
          } catch (error) {
            response.appendResponseLine(
              `${NAVIGATION_ERROR_PREFIX[target.type]}: ${getErrorMessage(error)}.`,
            );
          }
          if (dialogHandled) {
            response.appendResponseLine(
              `${action === 'dismiss' ? 'Dismissed' : 'Accepted'} a beforeunload dialog.`,
            );
            page.clearDialog();
          }
        } finally {
          if (initScriptId) {
            await page.pptrPage
              .removeScriptToEvaluateOnNewDocument(initScriptId)
              .catch(error => {
                logger?.(`Failed to remove init script`, error);
              });
          }
        }

        response.setIncludePages(true, {onlyPageId: page.id});
        if (
          request.params.includeSnapshot &&
          navigationSucceeded &&
          !page.getDialog()
        ) {
          response.includeSnapshot();
        }
        response.setListThirdPartyDeveloperTools({ignoreErrors: true});
        response.setListWebMcpTools();
      },
    };
  },
);

export const resizePage: PageToolFactory = definePageTool(() => ({
  name: 'resize_page',
  description:
    'Requests the specified page dimensions. Chrome may enforce a minimum window size, so the resulting page dimensions can differ from the requested values.',
  annotations: {
    category: ToolCategory.EMULATION,
    readOnlyHint: false,
  },
  schema: {
    width: zod.number().int().positive().describe('Page width'),
    height: zod.number().int().positive().describe('Page height'),
  },
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;

    try {
      const browser = page.pptrPage.browser();
      const windowId = await page.pptrPage.windowId();

      const bounds = await browser.getWindowBounds(windowId);

      if (bounds.windowState === 'fullscreen') {
        // Have to call this twice on Ubuntu when the window is in fullscreen mode.
        await browser.setWindowBounds(windowId, {windowState: 'normal'});
        await browser.setWindowBounds(windowId, {windowState: 'normal'});
      } else if (bounds.windowState !== 'normal') {
        await browser.setWindowBounds(windowId, {windowState: 'normal'});
      }
    } catch {
      // Window APIs are not supported on all platforms
    }
    await page.pptrPage.resize({
      contentWidth: request.params.width,
      contentHeight: request.params.height,
    });

    response.setIncludePages(true);
  },
}));

export const handleDialog: PageToolFactory = definePageTool(() => ({
  name: 'handle_dialog',
  description: `If a browser dialog was opened, use this command to handle it`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    action: zod
      .enum(['accept', 'dismiss'])
      .describe('Whether to dismiss or accept the dialog'),
    promptText: zod
      .string()
      .optional()
      .describe('Optional prompt text to enter into the dialog.'),
  },
  blockedByDialog: false,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const dialog = page.getDialog();
    if (!dialog) {
      throw new Error('No open dialog found');
    }

    switch (request.params.action) {
      case 'accept': {
        try {
          await dialog.accept(request.params.promptText);
        } catch (err) {
          // Likely already handled by the user outside of MCP.
          logger?.(err);
        }
        response.appendResponseLine('Successfully accepted the dialog');
        break;
      }
      case 'dismiss': {
        try {
          await dialog.dismiss();
        } catch (err) {
          // Likely already handled.
          logger?.(err);
        }
        response.appendResponseLine('Successfully dismissed the dialog');
        break;
      }
    }

    page.clearDialog();
    response.setIncludePages(true);
  },
}));

export const getTabId: PageToolFactory = definePageTool(() => ({
  name: 'get_tab_id',
  description: `Get the tab ID of the page`,
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: true,
    conditions: ['experimentalInteropTools'],
  },
  schema: {},
  blockedByDialog: false,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const tabId = (page.pptrPage as unknown as CdpPage)._tabId;
    response.setTabId(tabId);
    response.appendResponseLine(`Tab ID: ${tabId}`);
  },
}));
