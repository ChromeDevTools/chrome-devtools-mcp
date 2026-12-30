// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {stat, chmod, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import type {ParsedArguments} from '../../src/config/mcp-options.js';
import {TextSnapshot} from '../../src/TextSnapshot.js';
import {zod} from '../../src/third_party/index.js';
import {screenshot} from '../../src/tools/screenshot.js';
import {resolveCanonicalPath} from '../../src/utils/files.js';
import {screenshots} from '../snapshot.js';
import {createTempDir, html, withMcpContext} from '../utils.js';

const screenshotTool = screenshot({} as ParsedArguments);

/**
 * Reads the pixel width from a PNG buffer's IHDR chunk (bytes 16..19).
 */
function pngWidth(data: Buffer): number {
  return data.readUInt32BE(16);
}

/**
 * Reads the pixel height from a PNG buffer's IHDR chunk (bytes 20..23).
 */
function pngHeight(data: Buffer): number {
  return data.readUInt32BE(20);
}

describe('screenshot', () => {
  describe('browser_take_screenshot', () => {
    it('omitBackground preserves transparency and CSS backgrounds without persisting', async () => {
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage();
        await page.pptrPage.setViewport({width: 40, height: 40});
        await page.pptrPage.setContent(
          '<style>body{margin:0}div{width:20px;height:40px;background:rgb(15,23,42)}</style><div><canvas width="20" height="40"></canvas></div>',
        );
        for (const omitBackground of [true, false]) {
          await screenshotTool.handler(
            {params: {format: 'png', omitBackground}, page},
            response,
            context,
          );
          const capture = response.images.at(-1);
          assert.ok(capture);
          const pixels = await page.pptrPage.evaluate(async data => {
            const image = new Image();
            image.src = 'data:image/png;base64,' + data;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = 40;
            canvas.height = 40;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              throw new Error('No canvas context');
            }
            ctx.drawImage(image, 0, 0);
            return [
              Array.from(ctx.getImageData(5, 5, 1, 1).data),
              Array.from(ctx.getImageData(30, 5, 1, 1).data),
            ];
          }, capture.data);
          assert.deepStrictEqual(pixels, [
            [15, 23, 42, 255],
            omitBackground ? [0, 0, 0, 0] : [255, 255, 255, 255],
          ]);
        }
      });
    });

    it('with default options', async () => {
      await withMcpContext(async (response, context) => {
        const fixture = screenshots.basic;
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        await screenshotTool.handler(
          {params: {format: 'png'}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        assert.strictEqual(response.images[0].mimeType, 'image/png');
        assert.strictEqual(
          response.responseLines.at(0),
          "Took a screenshot of the current page's viewport.",
        );
      });
    });
    it('with full page', async () => {
      await withMcpContext(async (response, context) => {
        const fixture = screenshots.viewportOverflow;
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        await screenshotTool.handler(
          {
            params: {format: 'png', fullPage: true},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        assert.strictEqual(response.images[0].mimeType, 'image/png');
        assert.strictEqual(
          response.responseLines.at(0),
          'Took a screenshot of the full current page.',
        );
      });
    });

    it('with full page resulting in a large screenshot', async () => {
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;

        await page.setContent(
          html`${`<div style="color:blue;">test</div>`.repeat(6500)}
            <div
              id="red"
              style="color:blue;"
              >test</div
            > `,
        );
        await page.evaluate(() => {
          const el = document.querySelector('#red');
          return el?.scrollIntoViewIfNeeded();
        });

        await screenshotTool.handler(
          {
            params: {format: 'png', fullPage: true},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(response.images.length, 0);
        assert.strictEqual(
          response.responseLines.at(0),
          'Took a screenshot of the full current page.',
        );
        assert.ok(
          response.responseLines.at(1)?.match(/Saved screenshot to.*\.png/),
        );
      });
    });

    it('with element uid', async () => {
      await withMcpContext(async (response, context) => {
        const fixture = screenshots.button;

        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        context.getSelectedMcpPage().textSnapshot = await TextSnapshot.create(
          context.getSelectedMcpPage(),
        );
        await screenshotTool.handler(
          {
            params: {
              format: 'png',
              uid: '1_1',
            },
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        assert.strictEqual(response.images[0].mimeType, 'image/png');
        assert.strictEqual(
          response.responseLines.at(0),
          'Took a screenshot of node with uid "1_1".',
        );
      });
    });

    it('with filePath', async () => {
      using tmpDir = createTempDir();
      await withMcpContext(async (response, context) => {
        const filePath = join(tmpDir.path, 'test-screenshot.png');
        const fixture = screenshots.basic;
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        await screenshotTool.handler(
          {
            params: {format: 'png', filePath},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(response.images.length, 0);
        assert.strictEqual(
          response.responseLines.at(0),
          "Took a screenshot of the current page's viewport.",
        );
        const canonicalFilePath = await resolveCanonicalPath(filePath);
        assert.strictEqual(
          response.responseLines.at(1),
          `Saved screenshot to ${canonicalFilePath}.`,
        );

        const stats = await stat(filePath);
        assert.ok(stats.isFile());
        assert.ok(stats.size > 0);
      });
    });

    it('with unwritable filePath', async () => {
      if (process.platform === 'win32') {
        using tmpDir = createTempDir();
        const filePath = join(
          tmpDir.path,
          'readonly-file-for-screenshot-test.png',
        );
        // Create the file and make it read-only.
        await writeFile(filePath, '');
        await chmod(filePath, 0o400);

        try {
          await withMcpContext(async (response, context) => {
            const fixture = screenshots.basic;
            const page = context.getSelectedMcpPage().pptrPage;
            await page.setContent(fixture.html);
            await assert.rejects(
              screenshotTool.handler(
                {
                  params: {format: 'png', filePath},
                  page: context.getSelectedMcpPage(),
                },
                response,
                context,
              ),
            );
          });
        } finally {
          // Make the file writable again so it can be deleted.
          await chmod(filePath, 0o600);
        }
      } else {
        using dir = createTempDir('readonly-dir-for-screenshot-test-');
        await chmod(dir.path, 0o500);
        const filePath = join(dir.path, 'test-screenshot.png');

        try {
          await withMcpContext(async (response, context) => {
            const fixture = screenshots.basic;
            const page = context.getSelectedMcpPage().pptrPage;
            await page.setContent(fixture.html);
            await assert.rejects(
              screenshotTool.handler(
                {
                  params: {format: 'png', filePath},
                  page: context.getSelectedMcpPage(),
                },
                response,
                context,
              ),
            );
          });
        } finally {
          await chmod(dir.path, 0o700);
        }
      }
    });

    it('honors screenshotFormat default from CLI args', async () => {
      const tool = screenshot({
        screenshotFormat: 'jpeg',
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const fixture = screenshots.basic;
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        // No explicit format passed: zod should apply the CLI-driven default.
        await tool.handler(
          {
            params: {format: zod.object(tool.schema).parse({}).format},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        assert.strictEqual(response.images[0].mimeType, 'image/jpeg');
      });
    });

    it('downscales viewport screenshot when screenshotMaxWidth is set', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 100,
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setViewport({width: 800, height: 600});
        await page.setContent(
          html`<div style="width:100vw;height:100vh;background:red"></div>`,
        );

        await tool.handler(
          {params: {format: 'png'}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        const buf = Buffer.from(response.images[0].data, 'base64');
        assert.strictEqual(pngWidth(buf), 100);
        // Aspect ratio preserved: 800x600 -> 100x75.
        assert.strictEqual(pngHeight(buf), 75);
      });
    });

    it('honors screenshotMaxWidth at device scale factors above 1', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 100,
      } as ParsedArguments);
      await withMcpContext(
        async (response, context) => {
          const page = context.getSelectedMcpPage().pptrPage;
          assert.strictEqual(page.viewport(), null);
          await page.setContent(
            html`<div style="width:100vw;height:100vh;background:red"></div>`,
          );
          const source = await page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight,
            devicePixelRatio: window.devicePixelRatio,
          }));
          assert.strictEqual(source.devicePixelRatio, 2);

          await tool.handler(
            {params: {format: 'png'}, page: context.getSelectedMcpPage()},
            response,
            context,
          );

          assert.strictEqual(response.images.length, 1);
          const buf = Buffer.from(response.images[0].data, 'base64');
          assert.strictEqual(pngWidth(buf), 100);
          const expectedHeight = Math.round(
            source.height * (100 / source.width),
          );
          assert.ok(
            Math.abs(pngHeight(buf) - expectedHeight) <= 1,
            `expected height ~${expectedHeight}, got ${pngHeight(buf)}`,
          );
        },
        {args: ['--force-device-scale-factor=2']},
      );
    });

    it('downscales viewport screenshot when no viewport is emulated', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 100,
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;
        // No setViewport call here: the browser is launched and connected with
        // `defaultViewport: null`, so this is what a page looks like unless the
        // emulate tool has set a viewport.
        assert.strictEqual(page.viewport(), null);
        await page.setContent(
          html`<div style="width:100vw;height:100vh;background:red"></div>`,
        );
        const source = await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        }));

        await tool.handler(
          {params: {format: 'png'}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        assert.strictEqual(response.images.length, 1);
        const buf = Buffer.from(response.images[0].data, 'base64');
        assert.strictEqual(pngWidth(buf), 100);
        // The window size comes from the environment rather than an emulated
        // viewport, so allow a pixel of rounding slack on the derived height.
        const expectedHeight = Math.round(source.height * (100 / source.width));
        assert.ok(
          Math.abs(pngHeight(buf) - expectedHeight) <= 1,
          `expected height ~${expectedHeight}, got ${pngHeight(buf)}`,
        );
      });
    });

    it('downscales using the smaller scale when both max-width and max-height are set', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 400,
        screenshotMaxHeight: 60,
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setViewport({width: 800, height: 600});
        await page.setContent(
          html`<div style="width:100vw;height:100vh"></div>`,
        );

        await tool.handler(
          {params: {format: 'png'}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        const buf = Buffer.from(response.images[0].data, 'base64');
        // height bound dictates: 60/600 = 0.1 -> 80x60.
        assert.strictEqual(pngHeight(buf), 60);
        assert.strictEqual(pngWidth(buf), 80);
      });
    });

    it('does not resize when source is smaller than the max bounds', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 4000,
        screenshotMaxHeight: 4000,
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setViewport({width: 800, height: 600});
        await page.setContent(html`<div></div>`);

        await tool.handler(
          {params: {format: 'png'}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        const buf = Buffer.from(response.images[0].data, 'base64');
        assert.strictEqual(pngWidth(buf), 800);
        assert.strictEqual(pngHeight(buf), 600);
      });
    });

    it('downscales full page screenshot when screenshotMaxWidth is set', async () => {
      const tool = screenshot({
        screenshotMaxWidth: 200,
      } as ParsedArguments);
      await withMcpContext(async (response, context) => {
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setViewport({width: 800, height: 600});
        await page.setContent(
          html`<style>
              body {
                margin: 0;
              }</style
            ><div style="width:1000px;height:1500px;background:red"></div>`,
        );

        await tool.handler(
          {
            params: {format: 'png', fullPage: true},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );

        const buf = Buffer.from(response.images[0].data, 'base64');
        // Source is at least 1000x1500; scale = 200/1000 = 0.2 -> ~200x300.
        // Allow ±2px to absorb sub-pixel rasterization rounding by Chrome.
        assert.strictEqual(pngWidth(buf), 200);
        assert.ok(
          Math.abs(pngHeight(buf) - 300) <= 2,
          `expected height near 300, got ${pngHeight(buf)}`,
        );
      });
    });

    it('with malformed filePath', async () => {
      await withMcpContext(async (response, context) => {
        // Use a platform-specific invalid character.
        // On Windows, characters like '<', '>', ':', '"', '/', '\', '|', '?', '*' are invalid.
        // On POSIX, the null byte is invalid.
        const invalidChar = process.platform === 'win32' ? '>' : '\0';
        const filePath = `malformed${invalidChar}path.png`;
        const fixture = screenshots.basic;
        const page = context.getSelectedMcpPage().pptrPage;
        await page.setContent(fixture.html);
        await assert.rejects(
          screenshotTool.handler(
            {
              params: {format: 'png', filePath},
              page: context.getSelectedMcpPage(),
            },
            response,
            context,
          ),
        );
      });
    });
  });
});
