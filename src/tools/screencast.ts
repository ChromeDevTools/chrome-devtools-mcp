// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {ParsedArguments} from '../config/mcp-options.js';
import type {Page, ScreenRecording} from '../third_party/browser.js';
import {zod} from '../third_party/index.js';

import {ToolCategory} from './categories.js';
import {definePageTool, type PageToolFactory} from './ToolDefinition.js';

async function generateTempFilePath(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chrome-devtools-mcp-'));
  return path.join(dir, `screencast.mp4`);
}

/**
 * Returns the size of the capture area in device pixels.
 */
const getCapturePixelSize = async (
  pptrPage: Page,
  browserWindow: boolean,
): Promise<{maxWidth: number; maxHeight: number}> => {
  const {width, height, dpr} = await pptrPage.evaluate(
    (useWindowSize: boolean) => ({
      width: useWindowSize
        ? window.outerWidth || window.innerWidth
        : window.innerWidth,
      height: useWindowSize
        ? window.outerHeight || window.innerHeight
        : window.innerHeight,
      dpr: window.devicePixelRatio,
    }),
    browserWindow,
  );
  const scale = browserWindow ? Math.max(1, dpr) : dpr;
  return {
    maxWidth: Math.max(1, Math.round(width * scale)),
    maxHeight: Math.max(1, Math.round(height * scale)),
  };
};

export const startScreencast: PageToolFactory = definePageTool(
  (args: ParsedArguments) => ({
    name: 'screencast_start',
    description:
      'Starts recording a screencast (video) of the target page, or of its browser window when browserWindow is true.',
    annotations: {
      category: ToolCategory.DEBUGGING,
      readOnlyHint: false,
    },
    schema: {
      filePath: zod
        .string()
        .optional()
        .describe(
          'Output file path (.mp4). Uses mkdtemp to generate a unique path if not provided.',
        ),
      browserWindow: zod
        .boolean()
        .optional()
        .describe(
          'Set to true to record the browser window that shows the target page instead of only the page viewport, including browser UI and docked DevTools. Shows the active tab of the window. Requires Chrome 159 or later; older versions ignore this parameter and record only the page. Not supported in chrome-headless-shell or for undocked DevTools windows. Defaults to false.',
        ),
    },
    blockedByDialog: false,
    concurrency: 'exclusive',
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      const page = request.page;
      if (page.getScreenRecorder() !== null) {
        response.appendResponseLine(
          'Error: a screencast recording is already in progress. Use screencast_stop to stop it before starting a new one.',
        );
        return;
      }

      const requestedFilePath = request.params.filePath;
      const filePath = requestedFilePath ?? (await generateTempFilePath());

      // The built-in Chrome recorder (page.record) always produces mp4.
      const resolvedPath = await context.ensureExtension(filePath, '.mp4');

      let recorder: ScreenRecording;
      try {
        const browserWindow = Boolean(request.params.browserWindow);
        // Without explicit limits Chrome downscales frames to a small default
        // size. Record at the actual device pixel size of the capture area
        // instead.
        const {maxWidth, maxHeight} = await getCapturePixelSize(
          page.pptrPage,
          browserWindow,
        );
        recorder = await page.pptrPage.record({
          path: resolvedPath,
          fps: args?.screencastFps,
          maxWidth,
          maxHeight,
          ...(browserWindow ? {browserWindow: true} : {}),
        });
      } catch (err) {
        // If we generated a temporary directory for this recording, remove it so
        // a failed start does not leak an empty directory.
        if (requestedFilePath === undefined) {
          try {
            await fs.rm(path.dirname(resolvedPath), {
              recursive: true,
              force: true,
            });
          } catch {
            // no-op
          }
        }
        const message = err instanceof Error ? err.message : String(err);
        if (
          message.includes('Page.startScreenRecording') &&
          message.includes("wasn't found")
        ) {
          throw new Error(
            'The connected Chrome does not support screen recording. Update Chrome to a newer version.',
          );
        }
        throw err;
      }

      page.setScreenRecorder({recorder, filePath: resolvedPath});

      response.appendResponseLine(
        `Screencast recording started. The recording will be saved to ${resolvedPath}. Use ${stopScreencast(args).name} to stop recording.`,
      );
    },
  }),
);

export const stopScreencast: PageToolFactory = definePageTool(() => ({
  name: 'screencast_stop',
  description: 'Stops the active screencast recording on the target page.',
  annotations: {
    category: ToolCategory.DEBUGGING,
    readOnlyHint: false,
  },
  schema: {},
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const data = page.getScreenRecorder();
    if (!data) {
      response.appendResponseLine(
        'Error: no active screencast recording to stop.',
      );
      return;
    }
    try {
      await data.recorder.stop();
      response.appendResponseLine(
        `The screencast recording has been stopped and saved to ${data.filePath}.`,
      );
    } finally {
      page.setScreenRecorder(null);
    }
  },
}));
