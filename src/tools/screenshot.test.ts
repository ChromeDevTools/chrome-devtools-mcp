// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockElementHandle,
} from '../../tests/mocks.js';
import type {ParsedArguments} from '../config/mcp-options.js';
import {zod} from '../third_party/index.js';

import {screenshot} from './screenshot.js';

describe('screenshot', () => {
  for (const omitBackground of [true, false]) {
    it(`forwards omitBackground=${omitBackground} for viewport captures`, async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.screenshot.resolves(new Uint8Array());
      await screenshot(args).handler(
        {params: {format: 'png', omitBackground}, page},
        response,
        context,
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.screenshot, {
        type: 'png',
        fullPage: false,
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground,
      });
    });
  }

  describe('downscale clip', () => {
    for (const viewport of [{width: 800, height: 600}, null]) {
      const mode = viewport ? 'emulated viewport' : 'native viewport';

      it(`passes the scrolled ${mode} clip to page.screenshot`, async () => {
        const {page, context, response, args} = createHandlerMocks({
          screenshotMaxWidth: 100,
        });
        const pptrPage = page.pptrPage;
        pptrPage.viewport.returns(viewport);
        pptrPage.evaluate.resolves({
          x: 800,
          y: 1000,
          width: 1000,
          height: 700,
          devicePixelRatio: 2,
        });
        pptrPage.screenshot.resolves(new Uint8Array());

        await screenshot(args).handler(
          {params: {format: 'png'}, page},
          response,
          context,
        );

        sinon.assert.calledOnceWithExactly(pptrPage.screenshot, {
          type: 'png',
          quality: undefined,
          optimizeForSpeed: true,
          omitBackground: undefined,
          clip: {
            x: 800,
            y: 1000,
            width: viewport ? 800 : 1000,
            height: viewport ? 600 : 700,
            scale: viewport ? 0.125 : 0.05,
          },
        });
      });

      it(`adds the scroll offset to the element clip with ${mode}`, async () => {
        const {page, context, response, args} = createHandlerMocks({
          screenshotMaxWidth: 100,
        });
        const pptrPage = page.pptrPage;
        const {handle} = createMockElementHandle();
        page.getElementByUid.resolves(handle);
        handle.boundingBox.resolves({x: 120, y: 80, width: 400, height: 300});
        pptrPage.viewport.returns(viewport);
        pptrPage.evaluate.resolves({x: 800, y: 1000, devicePixelRatio: 2});
        pptrPage.screenshot.resolves(new Uint8Array());

        await screenshot(args).handler(
          {params: {format: 'png', uid: '1_1', omitBackground: true}, page},
          response,
          context,
        );

        sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
        sinon.assert.calledOnceWithExactly(pptrPage.screenshot, {
          type: 'png',
          quality: undefined,
          optimizeForSpeed: true,
          omitBackground: true,
          clip: {
            x: 920,
            y: 1080,
            width: 400,
            height: 300,
            scale: viewport ? 0.25 : 0.125,
          },
        });
        sinon.assert.notCalled(handle.screenshot);
      });
    }

    it('keeps the full-page clip at the document origin', async () => {
      const {page, context, response, args} = createHandlerMocks({
        screenshotMaxWidth: 100,
      });
      const pptrPage = page.pptrPage;
      pptrPage.evaluate.resolves({
        width: 1600,
        height: 2000,
        devicePixelRatio: 1,
      });
      pptrPage.screenshot.resolves(new Uint8Array());

      await screenshot(args).handler(
        {params: {format: 'png', fullPage: true, omitBackground: true}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(pptrPage.screenshot, {
        type: 'png',
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground: true,
        clip: {x: 0, y: 0, width: 1600, height: 2000, scale: 0.0625},
      });
    });

    it('uses element.screenshot when the element needs no downscaling', async () => {
      const {page, context, response, args} = createHandlerMocks({
        screenshotMaxWidth: 400,
      });
      const pptrPage = page.pptrPage;
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      handle.boundingBox.resolves({x: 120, y: 80, width: 400, height: 300});
      handle.screenshot.resolves(new Uint8Array());
      pptrPage.viewport.returns(null);
      pptrPage.evaluate.resolves({x: 800, y: 1000, devicePixelRatio: 1});

      await screenshot(args).handler(
        {params: {format: 'png', uid: '1_1', omitBackground: true}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(handle.screenshot, {
        type: 'png',
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground: true,
      });
    });

    it('warns when fullPage screenshot exceeds 16384px without downscaling', async () => {
      const {page, context, response, args} = createHandlerMocks({});
      const pptrPage = page.pptrPage;
      pptrPage.evaluate.resolves({
        width: 1200,
        height: 20000,
        devicePixelRatio: 1,
      });
      pptrPage.screenshot.resolves(new Uint8Array());

      await screenshot(args).handler(
        {params: {format: 'png', fullPage: true}, page},
        response,
        context,
      );

      sinon.assert.calledWithMatch(
        response.appendResponseLine,
        sinon.match(/exceed.*16384/i),
      );
    });

    it('does not warn when fullPage screenshot is within 16384px', async () => {
      const {page, context, response, args} = createHandlerMocks({});
      const pptrPage = page.pptrPage;
      pptrPage.evaluate.resolves({
        width: 1200,
        height: 5000,
        devicePixelRatio: 1,
      });
      pptrPage.screenshot.resolves(new Uint8Array());

      await screenshot(args).handler(
        {params: {format: 'png', fullPage: true}, page},
        response,
        context,
      );

      sinon.assert.neverCalledWithMatch(
        response.appendResponseLine,
        sinon.match(/exceed.*16384/i),
      );
    });
  });
  describe('browser_take_screenshot', () => {
    it('ignores quality', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.screenshot.resolves(new Uint8Array([1, 2, 3]));

      await screenshot(args).handler(
        {params: {format: 'png', quality: 0}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.pptrPage.screenshot, {
        type: 'png',
        fullPage: false,
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground: undefined,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        "Took a screenshot of the current page's viewport.",
      );
      sinon.assert.calledOnceWithExactly(response.attachImage, {
        mimeType: 'image/png',
        data: 'AQID',
      });
    });
    it('with jpeg', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.screenshot.resolves(new Uint8Array([1, 2, 3]));

      await screenshot(args).handler(
        {params: {format: 'jpeg'}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.pptrPage.screenshot, {
        type: 'jpeg',
        fullPage: false,
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground: undefined,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        "Took a screenshot of the current page's viewport.",
      );
      sinon.assert.calledOnceWithExactly(response.attachImage, {
        mimeType: 'image/jpeg',
        data: 'AQID',
      });
    });
    it('forwards the requested quality for jpeg', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.screenshot.resolves(new Uint8Array([1, 2, 3]));

      await screenshot(args).handler(
        {params: {format: 'jpeg', quality: 50}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.pptrPage.screenshot, {
        type: 'jpeg',
        fullPage: false,
        quality: 50,
        optimizeForSpeed: true,
        omitBackground: undefined,
      });
    });
    it('with webp', async () => {
      const {page, context, response, args} = createHandlerMocks({
        screenshotQuality: 80,
      });
      page.pptrPage.screenshot.resolves(new Uint8Array([1, 2, 3]));

      await screenshot(args).handler(
        {params: {format: 'webp'}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.pptrPage.screenshot, {
        type: 'webp',
        fullPage: false,
        quality: 80,
        optimizeForSpeed: true,
        omitBackground: undefined,
      });
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        "Took a screenshot of the current page's viewport.",
      );
      sinon.assert.calledOnceWithExactly(response.attachImage, {
        mimeType: 'image/webp',
        data: 'AQID',
      });
    });

    it('disposes the element handle after an element screenshot', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      handle.screenshot.resolves(new Uint8Array());

      await screenshot(args).handler(
        {params: {format: 'png', uid: '1_1'}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.getElementByUid, '1_1');
      sinon.assert.calledOnceWithExactly(handle.screenshot, {
        type: 'png',
        quality: undefined,
        optimizeForSpeed: true,
        omitBackground: undefined,
      });
      sinon.assert.notCalled(page.pptrPage.screenshot);
      sinon.assert.calledOnceWithExactly(handle.dispose);
    });

    it('disposes the element handle when the capture fails', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const {handle} = createMockElementHandle();
      page.getElementByUid.resolves(handle);
      handle.screenshot.rejects(new Error('Capture failed'));

      await assert.rejects(
        screenshot(args).handler(
          {params: {format: 'png', uid: '1_1'}, page},
          response,
          context,
        ),
        /Capture failed/,
      );

      sinon.assert.notCalled(page.pptrPage.screenshot);
      sinon.assert.calledOnceWithExactly(handle.dispose);
      sinon.assert.notCalled(response.attachImage);
    });

    it('keeps "png" as default format when no CLI override is set', async () => {
      const tool = screenshot({} as ParsedArguments);
      assert.strictEqual(zod.object(tool.schema).parse({}).format, 'png');
    });
  });
});
