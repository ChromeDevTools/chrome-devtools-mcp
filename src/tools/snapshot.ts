// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {loadBrowser, zod} from '../third_party/index.js';

import {ToolCategory} from './categories.js';
import {
  definePageTool,
  type PageToolFactory,
  timeoutSchema,
} from './ToolDefinition.js';

export const takeSnapshot: PageToolFactory = definePageTool(() => ({
  name: 'take_snapshot',
  description: `Take a text snapshot of the target page based on the a11y tree. The snapshot lists page elements along with a unique
identifier (uid). Always use the latest snapshot. Prefer taking a snapshot over taking a screenshot. The snapshot indicates the element selected
in the DevTools Elements panel (if any).`,
  annotations: {
    category: ToolCategory.DEBUGGING,
    // Not read-only due to filePath param.
    readOnlyHint: false,
  },
  schema: {
    verbose: zod
      .boolean()
      .optional()
      .describe(
        'Whether to include all possible information available in the full a11y tree. Default is false.',
      ),
    filePath: zod
      .string()
      .optional()
      .describe(
        'The absolute path, or a path relative to the current working directory, to save the snapshot to instead of attaching it to the response.',
      ),
    rootUid: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Optional uid of an element from a previous snapshot to scope the snapshot to that element subtree.',
      ),
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {
    filePath: true,
  },
  handler: async (request, response) => {
    response.includeSnapshot({
      verbose: request.params.verbose ?? false,
      filePath: request.params.filePath,
      rootUid: request.params.rootUid,
    });
  },
}));

export const waitFor: PageToolFactory = definePageTool(() => ({
  name: 'wait_for',
  description: `Wait for the specified text to appear on the selected page. By default, hidden text is also matched. Set visible to true to wait until the matched text is visible.`,
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: true,
  },
  schema: {
    text: zod
      .array(zod.string())
      .min(1)
      .describe(
        'Non-empty list of texts. Resolves when any value matches an ' +
          'accessible name exactly or is a substring of DOM text. Matching ' +
          'is case-sensitive and normalizes ASCII whitespace.',
      ),
    ...timeoutSchema,
    visible: zod
      .boolean()
      .default(false)
      .optional()
      .describe(
        'If true, wait until the matching text is visible. By default, hidden text also counts.',
      ),
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    try {
      await page.waitForTextOnPage(request.params.text, {
        timeout: request.params.timeout,
        visible: request.params.visible,
      });
    } catch (error) {
      const {TimeoutError} = await loadBrowser();
      if (error instanceof TimeoutError) {
        throw new TimeoutError(
          `${error.message}. Text matching is case-sensitive. Try a shorter ` +
            'distinctive substring.',
          {cause: error},
        );
      }
      throw error;
    }

    response.appendResponseLine(
      `Element matching one of ${JSON.stringify(request.params.text)} found.`,
    );

    response.includeSnapshot();
  },
}));
