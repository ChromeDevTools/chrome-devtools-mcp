/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {ParsedArguments} from '../config/mcp-options.js';
import {zod} from '../third_party/index.js';
import type {
  Page,
  ScreenRecorder,
  ScreenRecording,
  VideoFormat,
} from '../third_party/browser.js';

import {ToolCategory} from './categories.js';
import {definePageTool, type PageToolFactory} from './ToolDefinition.js';

async function generateTempFilePath(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chrome-devtools-mcp-'));
  return path.join(dir, `screencast.mp4`);
}

type SupportedVideoExtension = '.webm' | '.mp4';

const supportedExtensions: SupportedVideoExtension[] = ['.webm', '.mp4'];

/**
 * Resolves the output extension for the legacy ffmpeg-based recorder.
 *
 * Matches the extension case-insensitively so e.g. `.WEBM` is recognized as
 * WebM. An explicitly requested but unsupported extension is rejected rather
 * than being silently rewritten to `.mp4` (which would change both the format
 * and the output path from what was requested). A missing extension falls
 * back to `.mp4`. The matched extension is normalized to lower case.
 */
function getLegacyExtension(filePath: string): SupportedVideoExtension {
  const requestedExtension = path.extname(filePath);
  const matchedExtension = supportedExtensions.find(
    supportedExtension =>
      supportedExtension === requestedExtension.toLowerCase(),
  );
  if (!matchedExtension && requestedExtension !== '') {
    throw new Error(
      `Unsupported screencast file extension "${requestedExtension}". ` +
        `Supported formats: ${supportedExtensions.join(', ')} (case-insensitive).`,
    );
  }
  return matchedExtension ?? '.mp4';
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
    description: args?.experimentalScreencast
      ? 'Starts recording a screencast (video) of the target page.'
      : 'Starts recording a screencast (video) of the target page, or of its browser window when browserWindow is true.',
    annotations: {
      category: ToolCategory.DEBUGGING,
      readOnlyHint: false,
    },
    schema: {
      filePath: zod
        .string()
        .optional()
        .describe(
          args?.experimentalScreencast
            ? `Output file path (${supportedExtensions.join(',')} are supported). Uses mkdtemp to generate a unique path if not provided.`
            : 'Output file path (.mp4). Uses mkdtemp to generate a unique path if not provided.',
        ),
      ...(!args?.experimentalScreencast
        ? {
            browserWindow: zod
              .boolean()
              .optional()
              .describe(
                'Set to true to record the browser window that shows the target page instead of only the page viewport, including browser UI and docked DevTools. Shows the active tab of the window. Requires Chrome 159 or later; older versions ignore this parameter and record only the page. Not supported in chrome-headless-shell or for undocked DevTools windows. Defaults to false.',
              ),
          }
        : {}),
    },
    blockedByDialog: false,
    concurrency: 'exclusive',
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      const useLegacy = Boolean(args?.experimentalScreencast);

      const page = request.page;
      if (page.getScreenRecorder() !== null) {
        response.appendResponseLine(
          'Error: a screencast recording is already in progress. Use screencast_stop to stop it before starting a new one.',
        );
        return;
      }

      const requestedFilePath = request.params.filePath;
      const filePath = requestedFilePath ?? (await generateTempFilePath());

      // The built-in Chrome recorder (page.record) always produces mp4. The
      // legacy ffmpeg recorder (page.screencast) also supports WebM.
      const extension = useLegacy ? getLegacyExtension(filePath) : '.mp4';
      const resolvedPath = await context.ensureExtension(filePath, extension);

      let recorder: ScreenRecorder | ScreenRecording;
      try {
        if (useLegacy) {
          const format: VideoFormat = extension === '.webm' ? 'webm' : 'mp4';
          recorder = await page.pptrPage.screencast({
            path: resolvedPath,
            format,
            ffmpegPath: args?.experimentalFfmpegPath,
            fps: args?.screencastFps,
          });
        } else {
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
        }
      } catch (err) {
        // If we generated a temporary directory for this recording, remove it so
        // a failed start (e.g. ffmpeg missing) does not leak an empty directory.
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
        if (message.includes('ENOENT') && message.includes('ffmpeg')) {
          throw new Error(
            'ffmpeg is required for screencast recording but was not found. ' +
              'Install ffmpeg (https://ffmpeg.org/) and ensure it is available in your PATH.',
          );
        }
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
