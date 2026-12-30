// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockPuppeteerPage,
} from '../../tests/mocks.js';

import {getOsAppState, installPwa, launchPwa, uninstallPwa} from './pwa.js';

describe('pwa', () => {
  it('does not require a selected page for browser-scoped operations', async () => {
    const manifestId = 'https://example.com/pwa/';
    const startUrl = 'https://example.com/pwa/index.html';
    const {context, response, args} = createHandlerMocks();
    const pptrPage = createMockPuppeteerPage();
    pptrPage.url.returns(startUrl);
    context.getSelectedMcpPage.throws(new Error('No page selected'));
    context.installPWA.resolves(manifestId);
    context.launchPWA.resolves(pptrPage);
    context.getPWAState.resolves({badgeCount: 0, fileHandlers: []});
    context.uninstallPWA.resolves();

    await installPwa(args).handler(
      {params: {manifestId, installUrlOrBundleUrl: startUrl}},
      response,
      context,
    );
    await launchPwa(args).handler({params: {manifestId}}, response, context);
    await getOsAppState(args).handler(
      {params: {manifestId}},
      response,
      context,
    );
    await uninstallPwa(args).handler({params: {manifestId}}, response, context);

    sinon.assert.notCalled(context.getSelectedMcpPage);
    sinon.assert.calledOnceWithExactly(context.installPWA, {
      manifestId,
      installUrlOrBundleUrl: startUrl,
      displayMode: undefined,
    });
    sinon.assert.calledOnceWithExactly(context.launchPWA, {
      manifestId,
      url: undefined,
    });
    sinon.assert.calledOnceWithExactly(context.getPWAState, {manifestId});
    sinon.assert.calledOnceWithExactly(context.uninstallPWA, {manifestId});
    sinon.assert.calledTwice(response.setIncludePages);
    sinon.assert.alwaysCalledWithExactly(response.setIncludePages, true);
  });

  it('install_pwa rejects a file: bundle URL when fileNavigations is disabled', async () => {
    const {context, response, args} = createHandlerMocks({
      fileNavigations: false,
    });

    await assert.rejects(
      installPwa(args).handler(
        {
          params: {
            manifestId: 'isolated-app://app/',
            installUrlOrBundleUrl: 'file:///tmp/app.swbn',
          },
        },
        response,
        context,
      ),
      /Navigating to file: URLs is not allowed/,
    );
    sinon.assert.notCalled(context.installPWA);
  });

  it('install_pwa rejects a restricted manifest ID or install URL', async () => {
    const {context, response, args} = createHandlerMocks({
      javascriptEvaluation: false,
    });

    await assert.rejects(
      installPwa(args).handler(
        {params: {manifestId: 'chrome://settings/', installUrlOrBundleUrl: ''}},
        response,
        context,
      ),
      /Navigating to chrome: URLs is not allowed/,
    );
    await assert.rejects(
      installPwa(args).handler(
        {
          params: {
            manifestId: 'https://example.com/',
            installUrlOrBundleUrl: 'javascript:alert(1)',
          },
        },
        response,
        context,
      ),
      /Navigating to javascript: URLs is not allowed/,
    );
    sinon.assert.notCalled(context.installPWA);
  });

  it('install_pwa passes a file path through without URL validation', async () => {
    const {context, response, args} = createHandlerMocks({
      fileNavigations: false,
    });
    context.installPWA.resolves('isolated-app://app/');

    await installPwa(args).handler(
      {
        params: {
          manifestId: 'isolated-app://app/',
          installUrlOrBundleUrl: '/tmp/app.swbn',
        },
      },
      response,
      context,
    );

    sinon.assert.calledOnceWithExactly(context.installPWA, {
      manifestId: 'isolated-app://app/',
      installUrlOrBundleUrl: '/tmp/app.swbn',
      displayMode: undefined,
    });
  });

  it('launch_pwa rejects file: and restricted URLs', async () => {
    const {context, response, args} = createHandlerMocks({
      fileNavigations: false,
    });
    const manifestId = 'https://example.com/pwa/';

    await assert.rejects(
      launchPwa(args).handler(
        {params: {manifestId, url: 'file:///etc/passwd'}},
        response,
        context,
      ),
      /Navigating to file: URLs is not allowed/,
    );
    await assert.rejects(
      launchPwa(args).handler(
        {params: {manifestId, url: 'devtools://devtools/bundled/x.html'}},
        response,
        context,
      ),
      /Navigating to devtools: URLs is not allowed/,
    );
    sinon.assert.notCalled(context.launchPWA);
  });
});
