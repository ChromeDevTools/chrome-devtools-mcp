// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createMockExtension,
  createMockHTTPRequest,
  createMockMcpWorker,
  createMockPuppeteerBrowser,
  createMockPuppeteerPage,
  createMockPuppeteerTarget,
  createMockWebWorker,
  createMockServerConfig,
} from '../tests/mocks.js';
import {loadTraceAsBuffer} from '../tests/trace-processing/fixtures/load.js';
import {createConnectedMcpContext} from '../tests/utils.js';

import {UncaughtError} from './collectors/PageCollector.js';
import {ExtensionItemStore} from './collectors/ServiceWorkerCollector.js';
import type {ServerConfig} from './config/ServerConfig.js';
import {McpContext} from './McpContext.js';
import {McpPage} from './McpPage.js';
import {HeapSnapshotManager} from './processors/HeapSnapshotManager.js';
import {
  parseRawTraceBuffer,
  traceResultIsSuccess,
} from './processors/PerformanceTrace.js';
import {
  type Browser,
  CdpScreenRecording,
  Locator,
  type Target,
  TargetType,
} from './third_party/browser.js';
import {resolveCanonicalPath} from './utils/files.js';
import {stableIdSymbol} from './utils/id.js';
import {TaskRunner} from './utils/TaskRunner.js';

describe('McpContext', () => {
  function createPageTarget() {
    const page = createMockPuppeteerPage();
    page.emulateFocusedPage.resolves();
    const target = createMockPuppeteerTarget({page});
    target.type.returns(TargetType.PAGE);
    return {page, target};
  }

  async function createMockContext(options?: {
    browser?: sinon.SinonStubbedInstance<Browser>;
    config?: ServerConfig;
    heapSnapshotManager?: HeapSnapshotManager;
    targets?: Target[];
  }) {
    const browser = options?.browser ?? createMockPuppeteerBrowser();
    const defaultTarget = createMockPuppeteerTarget();
    browser.targets.returns(options?.targets ?? [defaultTarget]);
    return await createConnectedMcpContext(
      browser,
      {
        config: options?.config ?? createMockServerConfig(),
        heapSnapshotManager:
          options?.heapSnapshotManager ??
          new HeapSnapshotManager(new TaskRunner()),
      },
      Locator,
    );
  }

  describe('getServiceWorkerConsoleData', () => {
    it('resolves the service worker ID to the collector extension ID', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.targets.returns([]);
      const context = await createConnectedMcpContext(
        browser,
        {
          config: createMockServerConfig({
            performanceCrux: false,
          }),
          heapSnapshotManager: new HeapSnapshotManager(new TaskRunner()),
        },
        Locator,
      );
      const worker = createMockMcpWorker({
        id: 'sw-3',
        url: 'chrome-extension://extension-id/background.js',
      });
      const getWorkerById = sinon
        .stub(context, 'getWorkerById')
        .returns(worker);
      const messages = [
        Object.assign(
          new UncaughtError(
            {
              exceptionId: 1,
              text: 'Service worker error',
              lineNumber: 0,
              columnNumber: 0,
            },
            'extension-id',
          ),
          {[stableIdSymbol]: 1},
        ),
      ];
      const getData = sinon
        .stub(ExtensionItemStore.prototype, 'getData')
        .returns(messages);

      const result = context.getServiceWorkerConsoleData('sw-3');

      sinon.assert.calledOnceWithExactly(getWorkerById, 'sw-3');
      sinon.assert.calledOnceWithExactly(getData, 'extension-id');
      assert.strictEqual(result, messages);
      context.dispose();
    });

    for (const serviceWorkerId of ['sw-404', 'extension-id', 'dw-1', 'shw-2']) {
      it(`rejects ${serviceWorkerId} without reading console data`, async () => {
        const browser = createMockPuppeteerBrowser();
        browser.targets.returns([]);
        const context = await createConnectedMcpContext(
          browser,
          {
            config: createMockServerConfig({
              performanceCrux: false,
            }),
            heapSnapshotManager: new HeapSnapshotManager(new TaskRunner()),
          },
          Locator,
        );
        const getWorkerById = sinon.stub(context, 'getWorkerById');
        getWorkerById
          .withArgs('dw-1')
          .returns(createMockMcpWorker({id: 'dw-1', type: 'dedicated_worker'}));
        getWorkerById
          .withArgs('shw-2')
          .returns(createMockMcpWorker({id: 'shw-2', type: 'shared_worker'}));
        const getData = sinon.stub(ExtensionItemStore.prototype, 'getData');

        assert.throws(
          () => context.getServiceWorkerConsoleData(serviceWorkerId),
          new RegExp(
            `Service worker ${serviceWorkerId} not found\\. Call list_pages to get the current sw-N IDs\\.`,
          ),
        );

        sinon.assert.calledOnceWithExactly(getWorkerById, serviceWorkerId);
        sinon.assert.notCalled(getData);
        context.dispose();
      });
    }
  });

  describe('getServiceWorkerConsoleMessageById', () => {
    it('resolves the service worker ID to the collector extension ID', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.targets.returns([]);
      const context = await createConnectedMcpContext(
        browser,
        {
          config: createMockServerConfig({
            performanceCrux: false,
          }),
          heapSnapshotManager: new HeapSnapshotManager(new TaskRunner()),
        },
        Locator,
      );
      const worker = createMockMcpWorker({
        id: 'sw-3',
        url: 'chrome-extension://extension-id/background.js',
      });
      const getWorkerById = sinon
        .stub(context, 'getWorkerById')
        .returns(worker);
      const message = Object.assign(
        new UncaughtError(
          {
            exceptionId: 1,
            text: 'Service worker error',
            lineNumber: 0,
            columnNumber: 0,
          },
          'extension-id',
        ),
        {[stableIdSymbol]: 2},
      );
      const getById = sinon
        .stub(ExtensionItemStore.prototype, 'getById')
        .returns(message);

      const result = context.getServiceWorkerConsoleMessageById('sw-3', 2);

      sinon.assert.calledOnceWithExactly(getWorkerById, 'sw-3');
      sinon.assert.calledOnceWithExactly(getById, 'extension-id', 2);
      assert.strictEqual(result, message);
      context.dispose();
    });
  });

  describe('service worker network data', () => {
    it('returns requests emitted by the service worker', async () => {
      const worker = createMockWebWorker();
      const target = createMockPuppeteerTarget({
        url: 'chrome-extension://extension-id/background.js',
        type: TargetType.SERVICE_WORKER,
      });
      target.worker.resolves(worker);
      const browser = createMockPuppeteerBrowser();
      browser.targets.returns([target]);
      const context = await createConnectedMcpContext(
        browser,
        {
          config: createMockServerConfig({
            performanceCrux: false,
          }),
          heapSnapshotManager: new HeapSnapshotManager(new TaskRunner()),
        },
        Locator,
      );
      await new Promise(resolve => setTimeout(resolve, 0));
      const [serviceWorker] = context.getWorkers();
      assert.ok(serviceWorker);
      const request = createMockHTTPRequest();

      worker.emit('request', request);

      assert.deepStrictEqual(
        context.getServiceWorkerNetworkData(serviceWorker.id),
        [request],
      );
      assert.strictEqual(
        context.getServiceWorkerNetworkRequestById(serviceWorker.id, 1),
        request,
      );
      context.dispose();
    });
  });

  it('preserves an unread fallback across snapshots until read', async () => {
    const browser = createMockPuppeteerBrowser();
    const {target: firstTarget} = createPageTarget();
    const {page: secondPptrPage, target: secondTarget} = createPageTarget();
    const context = await createMockContext({
      browser,
      targets: [firstTarget, secondTarget],
    });
    const [, secondPage] = context.getPages();
    assert.ok(secondPage);
    context.selectPage(secondPage);
    await secondPage.init();

    secondPptrPage.isClosed.returns(true);
    browser.targets.returns([firstTarget]);

    // First snapshot detects the fallback.
    await context.createPagesSnapshot();
    // Second snapshot runs before the fallback has been read by the response
    // formatter.
    await context.createPagesSnapshot();

    assert.deepStrictEqual(context.getSelectedPageFallback(), {
      wasClosed: true,
    });

    await context.createPagesSnapshot();
    assert.strictEqual(context.getSelectedPageFallback(), undefined);
  });

  it('overwrites an unread fallback when a second fallback occurs before it is read', async () => {
    const browser = createMockPuppeteerBrowser();
    const {page: firstPptrPage, target: firstTarget} = createPageTarget();
    const {target: secondTarget} = createPageTarget();
    const {page: thirdPptrPage, target: thirdTarget} = createPageTarget();
    const context = await createMockContext({
      browser,
      targets: [firstTarget, secondTarget, thirdTarget],
    });
    const [firstPage, secondPage, thirdPage] = context.getPages();
    assert.ok(firstPage);
    assert.ok(secondPage);
    assert.ok(thirdPage);
    context.selectPage(thirdPage);
    await thirdPage.init();

    // First snapshot: thirdPage triggers a fallback to firstPage (recording
    // wasClosed: false on the third isClosed() call so it is distinguishable
    // from the second fallback).
    thirdPptrPage.isClosed
      .onFirstCall()
      .returns(true)
      .onSecondCall()
      .returns(true)
      .returns(false);
    browser.targets.returns([firstTarget, secondTarget]);
    await context.createPagesSnapshot();
    assert.ok(context.isPageSelected(firstPage));

    // Second snapshot before getSelectedPageFallback() is read: the newly
    // selected firstPage also closes and falls back to secondPage.
    firstPptrPage.isClosed.returns(true);
    browser.targets.returns([secondTarget]);
    await context.createPagesSnapshot();
    assert.ok(context.isPageSelected(secondPage));

    assert.deepStrictEqual(context.getSelectedPageFallback(), {
      wasClosed: true,
    });

    await context.createPagesSnapshot();
    assert.strictEqual(context.getSelectedPageFallback(), undefined);
  });

  it('clears the fallback when selectPage is called explicitly', async () => {
    const browser = createMockPuppeteerBrowser();
    const {target: firstTarget} = createPageTarget();
    const {page: secondPptrPage, target: secondTarget} = createPageTarget();
    const context = await createMockContext({
      browser,
      targets: [firstTarget, secondTarget],
    });
    const [firstPage, secondPage] = context.getPages();
    assert.ok(firstPage);
    assert.ok(secondPage);
    context.selectPage(secondPage);
    await secondPage.init();

    secondPptrPage.isClosed.returns(true);
    browser.targets.returns([firstTarget]);
    await context.createPagesSnapshot();

    context.selectPage(firstPage);
    assert.strictEqual(context.getSelectedPageFallback(), undefined);
  });

  it('disposes the selected page only once when context is disposed', async () => {
    const context = await createMockContext();
    const page = context.getSelectedMcpPage();
    const disposeSpy = sinon.spy(page, 'dispose');

    context.dispose();

    sinon.assert.calledOnceWithExactly(disposeSpy);
  });

  it('disposes a selected page that closed after being pruned from the snapshot', async () => {
    const browser = createMockPuppeteerBrowser();
    const {page: pptrPage, target} = createPageTarget();
    const context = await createMockContext({
      browser,
      targets: [target],
    });
    const page = context.getSelectedMcpPage();
    const disposeSpy = sinon.spy(page, 'dispose');

    // Prune the target from #mcpPages while the selected page is still open.
    browser.targets.returns([]);
    await context.createPagesSnapshot();
    sinon.assert.notCalled(disposeSpy);

    // The selected page closes before another snapshot runs.
    pptrPage.isClosed.returns(true);
    context.dispose();

    sinon.assert.calledOnceWithExactly(disposeSpy);
  });

  async function updateConfig(
    config: ServerConfig,
    context: McpContext,
    next: Partial<ServerConfig['resolved']>,
  ): Promise<void> {
    const previousArgs = config.resolved;
    config.commit(createMockServerConfig({...previousArgs, ...next}));
    await context.onConfigChanged(previousArgs);
  }

  it('falls back when the selected page is no longer a valid page target', async () => {
    const regularTarget = createMockPuppeteerTarget();
    const bgTarget = createMockPuppeteerTarget({
      type: TargetType.BACKGROUND_PAGE,
    });
    const config = createMockServerConfig({
      experimentalIncludeAllPages: true,
    });
    const context = await createMockContext({
      config,
      targets: [regularTarget, bgTarget],
    });
    const [regularPage, bgPage] = context.getPages();
    assert.ok(regularPage);
    assert.ok(bgPage);
    context.selectPage(bgPage);
    const disposeSpy = sinon.spy(bgPage, 'dispose');

    await updateConfig(config, context, {
      experimentalIncludeAllPages: false,
    });

    assert.ok(context.isPageSelected(regularPage));
    sinon.assert.calledOnceWithExactly(disposeSpy);
    assert.deepStrictEqual(context.getSelectedPageFallback(), {
      wasClosed: false,
    });
  });

  it('clears the selection when the selected page is no longer a valid page target and no other pages exist', async () => {
    const bgTarget = createMockPuppeteerTarget({
      type: TargetType.BACKGROUND_PAGE,
    });
    const config = createMockServerConfig({
      experimentalIncludeAllPages: true,
    });
    const context = await createMockContext({
      config,
      targets: [bgTarget],
    });
    const bgPage = context.getSelectedMcpPage();
    const disposeSpy = sinon.spy(bgPage, 'dispose');

    await updateConfig(config, context, {
      experimentalIncludeAllPages: false,
    });

    sinon.assert.calledOnceWithExactly(disposeSpy);
    assert.throws(() => context.getSelectedMcpPage(), /No page selected/);
    assert.deepStrictEqual(context.getSelectedPageFallback(), {
      wasClosed: false,
    });
  });

  it('preserves an unread fallback when the selection is cleared and a later snapshot selects a new page', async () => {
    const browser = createMockPuppeteerBrowser();
    const bgTarget = createMockPuppeteerTarget({
      type: TargetType.BACKGROUND_PAGE,
    });
    const config = createMockServerConfig({
      experimentalIncludeAllPages: true,
    });
    const context = await createMockContext({
      browser,
      config,
      targets: [bgTarget],
    });

    await updateConfig(config, context, {
      experimentalIncludeAllPages: false,
    });
    assert.throws(() => context.getSelectedMcpPage(), /No page selected/);

    const regularTarget = createMockPuppeteerTarget();
    browser.targets.returns([regularTarget, bgTarget]);
    await context.createPagesSnapshot();

    const [regularPage] = context.getPages();
    assert.ok(regularPage);
    assert.ok(context.isPageSelected(regularPage));
    assert.deepStrictEqual(context.getSelectedPageFallback(), {
      wasClosed: false,
    });
  });

  it('ignores prerender page targets and child page targets of a tab in createPagesSnapshot', async () => {
    const tabTarget = createMockPuppeteerTarget({
      url: 'https://example.com/',
      type: TargetType.TAB,
    });
    const childPageTarget = createMockPuppeteerTarget({
      url: 'https://example.com/',
      parent: tabTarget,
    });
    const prerenderTarget = createMockPuppeteerTarget({
      url: 'https://example.com/prerendered',
      subtype: 'prerender',
      parent: tabTarget,
    });
    const context = await createMockContext({
      targets: [tabTarget, prerenderTarget, childPageTarget],
    });

    const pages = context.getPages();
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(pages[0].target, tabTarget);
    assert.ok(context.isPageSelected(pages[0]));
  });

  it('ignores prerender page targets on targetcreated', async () => {
    const browser = createMockPuppeteerBrowser();
    const regularTarget = createMockPuppeteerTarget({
      url: 'https://example.com/',
    });
    const context = await createMockContext({
      browser,
      targets: [regularTarget],
    });
    const prerenderTarget = createMockPuppeteerTarget({
      url: 'https://example.com/prerendered',
      subtype: 'prerender',
    });

    browser.emit('targetcreated', prerenderTarget);

    const pages = context.getPages();
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(pages[0].target, regularTarget);
  });

  it('does not operate on a closed and already-disposed selected page in onConfigChanged or release methods', async () => {
    const browser = createMockPuppeteerBrowser();
    const pptrPage = createMockPuppeteerPage();
    const target = createMockPuppeteerTarget({page: pptrPage});
    const config = createMockServerConfig();
    const context = await createMockContext({
      browser,
      config,
      targets: [target],
    });
    const page = context.getSelectedMcpPage();
    pptrPage.isClosed.returns(true);
    browser.targets.returns([]);

    await context.createPagesSnapshot();

    const syncSourceMapsSpy = sinon.spy(page, 'syncSourceMaps');
    const disposeCommentBridgeSpy = sinon.spy(page, 'disposeCommentBridge');
    const disposeSpy = sinon.spy(page, 'dispose');

    await updateConfig(config, context, {sourceMaps: false});
    await context.releaseScreencasts();
    context.releaseDevToolsComments();
    context.dispose();

    sinon.assert.notCalled(syncSourceMapsSpy);
    sinon.assert.notCalled(disposeCommentBridgeSpy);
    sinon.assert.notCalled(disposeSpy);
  });

  describe('lazy browser connection', () => {
    function createLazyContext(getBrowser: () => Promise<Browser>) {
      const taskRunner = new TaskRunner();
      return McpContext.create(
        undefined,
        {
          config: createMockServerConfig({
            performanceCrux: false,
          }),
          heapSnapshotManager: new HeapSnapshotManager(taskRunner),
          taskRunner,
          getBrowser,
        },
        Locator,
      );
    }

    function createBrowser() {
      const browser = createMockPuppeteerBrowser();
      browser.targets.returns([]);
      return browser;
    }

    it('serializes concurrent createPagesSnapshot() calls', async () => {
      const browser = createBrowser();
      browser.targets.returns([createMockPuppeteerTarget()]);
      const {promise: initDone, resolve: finishInit} =
        Promise.withResolvers<void>();
      const init = sinon.stub(McpPage.prototype, 'init').resolves();
      init.onSecondCall().returns(initDone);
      const context = createLazyContext(async () => browser);
      await context.ensureBrowser();
      sinon.assert.calledOnce(init);

      const first = context.createPagesSnapshot();
      const second = context.createPagesSnapshot();
      await new Promise(resolve => setImmediate(resolve));
      sinon.assert.calledTwice(init);

      finishInit();
      await Promise.all([first, second]);
      sinon.assert.calledThrice(init);
      context.dispose();
    });

    it('returns one page task queue per page id', async () => {
      const browser = createBrowser();
      browser.targets.returns([
        createMockPuppeteerTarget(),
        createMockPuppeteerTarget(),
      ]);
      sinon.stub(McpPage.prototype, 'init').resolves();
      const context = createLazyContext(async () => browser);
      await context.ensureBrowser();
      const [first, second] = context.getPages();
      const queue = context.pageTaskQueue(first.id);
      assert.strictEqual(context.pageTaskQueue(first.id), queue);
      assert.notStrictEqual(context.pageTaskQueue(second.id), queue);
      assert.strictEqual(queue.parent, context.taskQueue);
      context.dispose();
    });

    it('returns the context task queue for a page id without a page', async () => {
      const browser = createBrowser();
      browser.targets.returns([createMockPuppeteerTarget()]);
      sinon.stub(McpPage.prototype, 'init').resolves();
      const context = createLazyContext(async () => browser);
      assert.strictEqual(context.pageTaskQueue(1), context.taskQueue);

      await context.ensureBrowser();
      const page = context.getSelectedMcpPage();
      assert.strictEqual(
        context.pageTaskQueue(page.id + 1000),
        context.taskQueue,
      );

      context.dispose();
      assert.strictEqual(context.pageTaskQueue(page.id), context.taskQueue);
    });

    it('disposes the page task queue with the page', async () => {
      const browser = createBrowser();
      browser.targets.returns([createMockPuppeteerTarget()]);
      sinon.stub(McpPage.prototype, 'init').resolves();
      const context = createLazyContext(async () => browser);
      await context.ensureBrowser();
      const page = context.getSelectedMcpPage();
      const {promise: release, resolve: finishRunning} =
        Promise.withResolvers<void>();
      const running = (async () => {
        using guard = await context.pageTaskQueue(page.id).scheduleTask();
        await release;
      })();
      const waiting = context.pageTaskQueue(page.id).scheduleTask();

      context.dispose();

      await assert.rejects(waiting, new RegExp(`Page ${page.id} is closed\\.`));
      finishRunning();
      await running;
    });

    it('does not connect until ensureBrowser() is called', async () => {
      const browser = createBrowser();
      const getBrowser = sinon.stub<[], Promise<Browser>>().resolves(browser);
      const context = createLazyContext(getBrowser);

      sinon.assert.notCalled(getBrowser);
      assert.throws(() => context.browser, /Not connected to a browser/);

      assert.strictEqual(await context.ensureBrowser(), browser);
      assert.strictEqual(context.browser, browser);
      sinon.assert.calledOnce(getBrowser);
      context.dispose();
    });

    it('resets the browser state and reports a reconnect notice once when the browser changes', async () => {
      const firstBrowser = createBrowser();
      firstBrowser.targets.returns([createMockPuppeteerTarget()]);
      const secondBrowser = createBrowser();
      const getBrowser = sinon.stub<[], Promise<Browser>>();
      getBrowser.onFirstCall().resolves(firstBrowser);
      getBrowser.onSecondCall().resolves(secondBrowser);
      const context = createLazyContext(getBrowser);

      await context.ensureBrowser();
      assert.ok(!context.consumeReconnectNotice());
      context.getSelectedMcpPage().setRunningPerformanceTrace({});

      await context.ensureBrowser();

      assert.strictEqual(context.browser, secondBrowser);
      assert.ok(!context.isRunningPerformanceTrace());
      sinon.assert.calledWith(
        firstBrowser.off,
        'targetcreated',
        sinon.match.func,
      );
      assert.ok(context.consumeReconnectNotice(), 'notice available once');
      assert.ok(!context.consumeReconnectNotice(), 'notice does not repeat');
      context.dispose();
    });

    it('starts over if initializing the browser state fails', async () => {
      const browser = createBrowser();
      browser.targets.onFirstCall().throws(new Error('init failed'));
      const context = createLazyContext(async () => browser);

      await assert.rejects(context.ensureBrowser(), /init failed/);
      assert.throws(() => context.browser, /Not connected to a browser/);

      await context.ensureBrowser();
      assert.strictEqual(context.browser, browser);
      assert.ok(!context.consumeReconnectNotice());
      context.dispose();
    });

    describe('when the browser is replaced during a hanging initialization', () => {
      function setUpHangingInit() {
        const firstBrowser = createBrowser();
        const secondBrowser = createBrowser();
        const getBrowser = sinon.stub<[], Promise<Browser>>();
        getBrowser.onFirstCall().resolves(firstBrowser);
        getBrowser.onSecondCall().resolves(secondBrowser);
        const context = createLazyContext(getBrowser);
        const hangingSnapshot = Promise.withResolvers<McpPage[]>();
        sinon
          .stub(context, 'createPagesSnapshot')
          .callThrough()
          .onFirstCall()
          .returns(hangingSnapshot.promise);
        return {context, firstBrowser, secondBrowser, hangingSnapshot};
      }

      it('does not touch the new browser state once the stale call resumes', async () => {
        const {context, firstBrowser, secondBrowser, hangingSnapshot} =
          setUpHangingInit();

        const staleCall = context.ensureBrowser();
        await context.ensureBrowser();
        for (const call of firstBrowser.on.getCalls()) {
          sinon.assert.calledWithExactly(firstBrowser.off, ...call.args);
        }
        const firstBrowserOnCalls = firstBrowser.on.callCount;
        const secondBrowserOnCalls = secondBrowser.on.callCount;

        hangingSnapshot.resolve([]);
        await assert.rejects(staleCall, /Browser was replaced/);

        assert.strictEqual(context.browser, secondBrowser);
        sinon.assert.callCount(firstBrowser.on, firstBrowserOnCalls);
        sinon.assert.callCount(secondBrowser.on, secondBrowserOnCalls);
        assert.ok(!context.consumeReconnectNotice());
        context.dispose();
      });

      it('does not reset the new browser state when the stale call fails', async () => {
        const {context, secondBrowser, hangingSnapshot} = setUpHangingInit();

        const staleCall = context.ensureBrowser();
        await context.ensureBrowser();

        hangingSnapshot.reject(new Error('init failed'));
        await assert.rejects(staleCall, /init failed/);

        assert.strictEqual(context.browser, secondBrowser);
        sinon.assert.notCalled(secondBrowser.off);
        context.dispose();
      });
    });

    describe('when the same browser is returned during a hanging initialization', () => {
      function setUpHangingInit() {
        const browser = createBrowser();
        const context = createLazyContext(async () => browser);
        const hangingSnapshot = Promise.withResolvers<McpPage[]>();
        const createPagesSnapshot = sinon
          .stub(context, 'createPagesSnapshot')
          .callThrough()
          .onFirstCall()
          .returns(hangingSnapshot.promise);
        return {context, browser, hangingSnapshot, createPagesSnapshot};
      }

      it('waits for the pending initialization', async () => {
        const {context, browser, hangingSnapshot, createPagesSnapshot} =
          setUpHangingInit();

        const firstCall = context.ensureBrowser();
        let joinedCallSettled = false;
        const joinedCall = context.ensureBrowser().finally(() => {
          joinedCallSettled = true;
        });
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(!joinedCallSettled);

        hangingSnapshot.resolve([]);
        assert.strictEqual(await firstCall, browser);
        assert.strictEqual(await joinedCall, browser);
        sinon.assert.calledOnce(createPagesSnapshot);
        sinon.assert.notCalled(browser.off);
        context.dispose();
      });

      it('fails the joined call too and starts over on the next call', async () => {
        const {context, browser, hangingSnapshot, createPagesSnapshot} =
          setUpHangingInit();

        const firstCall = context.ensureBrowser();
        const joinedCall = context.ensureBrowser();
        hangingSnapshot.reject(new Error('init failed'));
        await assert.rejects(firstCall, /init failed/);
        await assert.rejects(joinedCall, /init failed/);
        assert.throws(() => context.browser, /Not connected to a browser/);

        assert.strictEqual(await context.ensureBrowser(), browser);
        sinon.assert.calledTwice(createPagesSnapshot);
        context.dispose();
      });
    });
  });
  describe('loadResource', () => {
    describe('file protocol', () => {
      it('rejects blocked file URLs before accessing the filesystem', async () => {
        const context = await createMockContext({
          config: createMockServerConfig({blockedUrlPattern: ['file:///*']}),
        });
        const validatePath = sinon.stub(context, 'validatePath');
        try {
          await assert.rejects(
            context.loadResource('file:///tmp/blocked.map'),
            /Blocked by blocklist/,
          );
          sinon.assert.notCalled(validatePath);
        } finally {
          context.dispose();
        }
      });
    });
    describe('https protocol', () => {
      it('rejects non-success responses and redacts the resource URL', async () => {
        const context = await createMockContext();
        const response = new Response('not found', {status: 404});
        const text = sinon.spy(response, 'text');
        sinon.stub(globalThis, 'fetch').resolves(response);
        try {
          await assert.rejects(
            context.loadResource(
              'https://example.com/missing.map?token=secret',
            ),
            {
              message:
                'Failed to load resource: https://example.com/missing.map?REDACTED',
            },
          );
          sinon.assert.notCalled(text);
        } finally {
          context.dispose();
        }
      });
    });
  });

  describe('onConfigChanged', () => {
    it('reads the updated CrUX setting from the shared config', async () => {
      const config = createMockServerConfig({
        performanceCrux: true,
      });
      const context = await createMockContext({config});

      await updateConfig(config, context, {performanceCrux: false});

      assert.strictEqual(context.isCruxEnabled(), false);
    });

    it('reads the updated allowUnrestrictedPaths setting from the shared config', async () => {
      const config = createMockServerConfig({
        allowUnrestrictedPaths: false,
      });
      const context = await createMockContext({config});
      const outsidePath = path.resolve(os.homedir(), 'anywhere.txt');
      await assert.rejects(context.validatePath(outsidePath), /Access denied/);

      await updateConfig(config, context, {allowUnrestrictedPaths: true});

      assert.strictEqual(
        await context.validatePath(outsidePath),
        await resolveCanonicalPath(outsidePath),
      );
    });

    it('updates sourceMaps on existing pages only when changed', async () => {
      const config = createMockServerConfig({
        sourceMaps: true,
      });
      const context = await createMockContext({config});
      const mcpPage = context.getSelectedMcpPage();
      const syncSourceMapsSpy = sinon.spy(mcpPage, 'syncSourceMaps');

      await updateConfig(config, context, {sourceMaps: true});
      sinon.assert.notCalled(syncSourceMapsSpy);

      await updateConfig(config, context, {sourceMaps: false});
      sinon.assert.calledOnceWithExactly(syncSourceMapsSpy);

      syncSourceMapsSpy.resetHistory();
      await updateConfig(config, context, {
        performanceCrux: false,
        sourceMaps: false,
      });
      sinon.assert.notCalled(syncSourceMapsSpy);

      await updateConfig(config, context, {sourceMaps: true});
      sinon.assert.calledOnceWithExactly(syncSourceMapsSpy);
    });

    it('updates browser network restrictions only when blockedUrlPattern or allowedUrlPattern changes', async () => {
      const browser = createMockPuppeteerBrowser();
      const config = createMockServerConfig();
      const context = await createMockContext({browser, config});
      const mcpPage = context.getSelectedMcpPage();
      const clearNetworkConditionsSpy = sinon.spy(
        mcpPage,
        'clearNetworkConditions',
      );

      await updateConfig(config, context, {performanceCrux: false});
      sinon.assert.notCalled(browser.restrictNetwork);
      sinon.assert.notCalled(clearNetworkConditionsSpy);

      await updateConfig(config, context, {
        blockedUrlPattern: ['https://blocked.example.com/*'],
      });
      sinon.assert.calledOnceWithExactly(clearNetworkConditionsSpy);
      sinon.assert.calledOnceWithExactly(browser.restrictNetwork, {
        blocklist: ['https://blocked.example.com/*'],
        allowlist: undefined,
      });
      sinon.assert.callOrder(
        clearNetworkConditionsSpy,
        browser.restrictNetwork,
      );

      browser.restrictNetwork.resetHistory();
      clearNetworkConditionsSpy.resetHistory();
      await updateConfig(config, context, {
        blockedUrlPattern: ['https://blocked.example.com/*'],
      });
      sinon.assert.notCalled(browser.restrictNetwork);
      sinon.assert.notCalled(clearNetworkConditionsSpy);

      await updateConfig(config, context, {
        blockedUrlPattern: undefined,
        allowedUrlPattern: ['https://allowed.example.com/*'],
      });
      sinon.assert.calledOnceWithExactly(clearNetworkConditionsSpy);
      sinon.assert.calledOnceWithExactly(browser.restrictNetwork, {
        blocklist: undefined,
        allowlist: ['https://allowed.example.com/*'],
      });
      sinon.assert.callOrder(
        clearNetworkConditionsSpy,
        browser.restrictNetwork,
      );

      browser.restrictNetwork.resetHistory();
      clearNetworkConditionsSpy.resetHistory();
      await updateConfig(config, context, {
        allowedUrlPattern: undefined,
      });
      sinon.assert.calledOnceWithExactly(browser.restrictNetwork, {
        blocklist: undefined,
        allowlist: undefined,
      });
      sinon.assert.notCalled(clearNetworkConditionsSpy);
    });

    it('does not connect a browser when network restrictions change before ensureBrowser() is called', async () => {
      const config = createMockServerConfig();
      const getBrowser = sinon
        .stub<[], Promise<Browser>>()
        .resolves(createMockPuppeteerBrowser());
      const taskRunner = new TaskRunner();
      const context = McpContext.create(
        undefined,
        {
          config,
          heapSnapshotManager: new HeapSnapshotManager(taskRunner),
          taskRunner,
          getBrowser,
        },
        Locator,
      );

      await updateConfig(config, context, {
        blockedUrlPattern: ['https://blocked.example.com/*'],
      });

      sinon.assert.notCalled(getBrowser);
      context.dispose();
    });

    it('does not eagerly call browser.visualizeInput on initial browser connection', async () => {
      const browser = createMockPuppeteerBrowser();
      const config = createMockServerConfig({visualizeClicks: true});
      await createMockContext({browser, config});

      sinon.assert.notCalled(browser.visualizeInput);
    });

    it('updates click visualization on tracked pages only when visualizeClicks changes', async () => {
      const config = createMockServerConfig();
      const context = await createMockContext({config});
      const mcpPage = context.getSelectedMcpPage();
      const syncInputVisualizationSpy = sinon.spy(
        mcpPage,
        'syncInputVisualization',
      );

      await updateConfig(config, context, {performanceCrux: false});
      sinon.assert.notCalled(syncInputVisualizationSpy);

      await updateConfig(config, context, {visualizeClicks: true});
      sinon.assert.calledOnceWithExactly(syncInputVisualizationSpy);

      syncInputVisualizationSpy.resetHistory();
      await updateConfig(config, context, {visualizeClicks: true});
      sinon.assert.notCalled(syncInputVisualizationSpy);

      await updateConfig(config, context, {visualizeClicks: false});
      sinon.assert.calledOnceWithExactly(syncInputVisualizationSpy);
    });

    it('does not connect a browser when visualizeClicks changes before ensureBrowser() is called', async () => {
      const config = createMockServerConfig();
      const getBrowser = sinon
        .stub<[], Promise<Browser>>()
        .resolves(createMockPuppeteerBrowser());
      const taskRunner = new TaskRunner();
      const context = McpContext.create(
        undefined,
        {
          config,
          heapSnapshotManager: new HeapSnapshotManager(taskRunner),
          taskRunner,
          getBrowser,
        },
        Locator,
      );

      await updateConfig(config, context, {visualizeClicks: true});

      sinon.assert.notCalled(getBrowser);
      context.dispose();
    });

    it('isolates click visualization failures to the failing page', async () => {
      const failingPage = createMockPuppeteerPage();
      failingPage.isClosed.onFirstCall().returns(false);
      failingPage.isClosed.returns(true);
      failingPage.visualizeInput
        .onFirstCall()
        .rejects(new Error('Target closed'));
      const healthyPage = createMockPuppeteerPage();
      const failingTarget = createMockPuppeteerTarget({
        page: failingPage,
        url: 'https://a.example',
      });
      const healthyTarget = createMockPuppeteerTarget({
        page: healthyPage,
        url: 'https://b.example',
      });
      const config = createMockServerConfig();
      const context = await createMockContext({
        config,
        targets: [failingTarget, healthyTarget],
      });
      const [firstMcpPage, secondMcpPage] = context.getPages();
      await firstMcpPage.init();
      await secondMcpPage.init();

      await updateConfig(config, context, {visualizeClicks: true});

      sinon.assert.calledOnceWithExactly(failingPage.visualizeInput, {
        clicks: true,
      });
      sinon.assert.calledOnceWithExactly(healthyPage.visualizeInput, {
        clicks: true,
      });
    });

    it('reads updated blockedUrlPattern and allowedUrlPattern in loadResource', async () => {
      sinon.stub(globalThis, 'fetch').callsFake(async () => new Response('ok'));
      const config = createMockServerConfig();
      const context = await createMockContext({config});

      assert.strictEqual(
        await context.loadResource('https://example.com/resource.map'),
        'ok',
      );

      await updateConfig(config, context, {
        blockedUrlPattern: ['https://example.com/*'],
      });
      await assert.rejects(
        context.loadResource('https://example.com/resource.map'),
        /Blocked by blocklist/,
      );

      await updateConfig(config, context, {
        blockedUrlPattern: undefined,
        allowedUrlPattern: ['https://allowed.example.com/*'],
      });
      await assert.rejects(
        context.loadResource('https://example.com/resource.map'),
        /Not allowed by allowlist/,
      );
      assert.strictEqual(
        await context.loadResource('https://allowed.example.com/resource.map'),
        'ok',
      );
    });

    it('refreshes the pages when experimentalIncludeAllPages changes', async () => {
      const config = createMockServerConfig({
        experimentalIncludeAllPages: false,
      });
      const context = await createMockContext({config});
      const snapshotSpy = sinon.spy(context, 'createPagesSnapshot');

      await updateConfig(config, context, {experimentalIncludeAllPages: true});

      sinon.assert.calledOnceWithExactly(snapshotSpy);
    });

    it('releases feature state when capabilities transition from enabled to disabled', async () => {
      const config = createMockServerConfig({
        memoryDebugging: true,
      });
      const context = await createMockContext({config});
      const releaseScreencasts = sinon
        .stub(context, 'releaseScreencasts')
        .resolves();
      const releaseHeapSnapshots = sinon.stub(context, 'releaseHeapSnapshots');
      const releasePerformanceTrace = sinon
        .stub(context, 'releasePerformanceTrace')
        .resolves();
      const releaseDevToolsComments = sinon.stub(
        context,
        'releaseDevToolsComments',
      );

      await updateConfig(config, context, {
        categoryDebugging: false,
        categoryPerformance: false,
        memoryDebugging: false,
      });

      sinon.assert.calledOnceWithExactly(releaseScreencasts);
      sinon.assert.calledOnceWithExactly(releaseHeapSnapshots);
      sinon.assert.calledOnceWithExactly(releasePerformanceTrace);
      sinon.assert.calledOnceWithExactly(releaseDevToolsComments);
    });

    it('releases feature state when switching to slim mode', async () => {
      const config = createMockServerConfig({
        memoryDebugging: true,
      });
      const context = await createMockContext({config});
      const releaseScreencasts = sinon
        .stub(context, 'releaseScreencasts')
        .resolves();
      const releaseHeapSnapshots = sinon.stub(context, 'releaseHeapSnapshots');
      const releasePerformanceTrace = sinon
        .stub(context, 'releasePerformanceTrace')
        .resolves();
      const releaseDevToolsComments = sinon.stub(
        context,
        'releaseDevToolsComments',
      );

      await updateConfig(config, context, {slim: true});

      sinon.assert.calledOnceWithExactly(releaseScreencasts);
      sinon.assert.calledOnceWithExactly(releaseHeapSnapshots);
      sinon.assert.calledOnceWithExactly(releasePerformanceTrace);
      sinon.assert.calledOnceWithExactly(releaseDevToolsComments);
    });

    it('does not release state of capabilities that stay enabled or stay disabled', async () => {
      const config = createMockServerConfig({
        memoryDebugging: false,
      });
      const context = await createMockContext({config});
      const releaseScreencasts = sinon
        .stub(context, 'releaseScreencasts')
        .resolves();
      const releaseHeapSnapshots = sinon.stub(context, 'releaseHeapSnapshots');
      const releasePerformanceTrace = sinon
        .stub(context, 'releasePerformanceTrace')
        .resolves();
      const releaseDevToolsComments = sinon.stub(
        context,
        'releaseDevToolsComments',
      );

      await updateConfig(config, context, {
        memoryDebugging: false,
      });

      sinon.assert.notCalled(releaseScreencasts);
      sinon.assert.notCalled(releaseHeapSnapshots);
      sinon.assert.notCalled(releasePerformanceTrace);
      sinon.assert.notCalled(releaseDevToolsComments);
    });
  });

  describe('releaseState', () => {
    it('stops and clears the screencast recording', async () => {
      const context = await createMockContext();
      const page = context.getSelectedMcpPage();
      const recorder = sinon.createStubInstance(CdpScreenRecording);
      recorder.stop.resolves();
      page.setScreenRecorder({recorder, filePath: '/tmp/video.mp4'});

      await context.releaseScreencasts();

      sinon.assert.calledOnceWithExactly(recorder.stop);
      assert.strictEqual(page.getScreenRecorder(), null);
    });

    it('clears the screencast recording when stopping fails', async () => {
      const context = await createMockContext();
      const page = context.getSelectedMcpPage();
      const recorder = sinon.createStubInstance(CdpScreenRecording);
      recorder.stop.rejects(new Error('recorder error'));
      page.setScreenRecorder({recorder, filePath: '/tmp/video.mp4'});

      await context.releaseScreencasts();

      sinon.assert.calledOnceWithExactly(recorder.stop);
      assert.strictEqual(page.getScreenRecorder(), null);
    });

    it('disposes loaded heap snapshots', async () => {
      const heapSnapshotManager = new HeapSnapshotManager(new TaskRunner());
      const context = await createMockContext({
        heapSnapshotManager,
      });
      await context.getHeapSnapshotStats(
        path.join(process.cwd(), 'tests/fixtures/example.heapsnapshot'),
      );

      context.releaseHeapSnapshots();

      assert.strictEqual(heapSnapshotManager.hasSnapshots(), false);
    });

    it('does not dispose heapSnapshotManager when no snapshots are loaded', async () => {
      const heapSnapshotManager = new HeapSnapshotManager(new TaskRunner());
      const disposeSpy = sinon.spy(heapSnapshotManager, 'dispose');
      const context = await createMockContext({heapSnapshotManager});

      context.releaseHeapSnapshots();

      sinon.assert.notCalled(disposeSpy);
    });

    it('stops the running performance trace and clears recorded traces', async () => {
      const {page: pptrPage, target} = createPageTarget();
      const context = await createMockContext({targets: [target]});
      context.getSelectedMcpPage().setRunningPerformanceTrace({});
      const traceResult = await parseRawTraceBuffer(
        loadTraceAsBuffer('basic-trace.json.gz'),
      );
      assert.ok(traceResultIsSuccess(traceResult));
      context.storeTraceRecording(traceResult);

      await context.releasePerformanceTrace();

      sinon.assert.calledOnceWithExactly(pptrPage.tracing.stop);
      assert.strictEqual(context.isRunningPerformanceTrace(), false);
      assert.deepStrictEqual(context.recordedTraces(), []);
    });

    it('disposes comment bridges once per page when devtoolsComments is released', async () => {
      const context = await createMockContext();
      const mcpPage = context.getSelectedMcpPage();
      const disposeCommentBridgeSpy = sinon.spy(
        mcpPage,
        'disposeCommentBridge',
      );

      context.releaseDevToolsComments();

      sinon.assert.calledOnceWithExactly(disposeCommentBridgeSpy);
    });
  });

  describe('onBrowserClosed', () => {
    it('disposes browser state and surfaces a reconnect notice on the next connection', async () => {
      const browser1 = createMockPuppeteerBrowser();
      browser1.targets.returns([createPageTarget().target]);
      const browser2 = createMockPuppeteerBrowser();
      browser2.targets.returns([createPageTarget().target]);
      const getBrowser = sinon
        .stub<[], Promise<Browser>>()
        .onFirstCall()
        .resolves(browser1)
        .onSecondCall()
        .resolves(browser2);
      const taskRunner = new TaskRunner();
      const context = McpContext.create(
        undefined,
        {
          config: createMockServerConfig(),
          heapSnapshotManager: new HeapSnapshotManager(taskRunner),
          taskRunner,
          getBrowser,
        },
        Locator,
      );

      await context.ensureBrowser();
      assert.strictEqual(context.consumeReconnectNotice(), false);
      const [firstPage] = context.getPages();
      assert.ok(firstPage);
      const disposeSpy = sinon.spy(firstPage, 'dispose');

      context.onBrowserClosed();

      sinon.assert.calledOnceWithExactly(disposeSpy);
      assert.deepStrictEqual(context.getPages(), []);
      assert.throws(() => context.browser, /Not connected to a browser/);

      await context.ensureBrowser();
      assert.strictEqual(context.consumeReconnectNotice(), true);
      context.dispose();
    });

    it('is a no-op before a browser connects', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.targets.returns([createPageTarget().target]);
      const getBrowser = sinon.stub<[], Promise<Browser>>().resolves(browser);
      const taskRunner = new TaskRunner();
      const context = McpContext.create(
        undefined,
        {
          config: createMockServerConfig(),
          heapSnapshotManager: new HeapSnapshotManager(taskRunner),
          taskRunner,
          getBrowser,
        },
        Locator,
      );

      context.onBrowserClosed();
      await context.ensureBrowser();

      assert.strictEqual(context.consumeReconnectNotice(), false);
      context.dispose();
    });
  });

  describe('extension operation deadline', () => {
    it('leaves no deadline timer pending after an install completes', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.installExtension.resolves(createMockExtension({id: 'abcdef'}));
      const context = await createMockContext({browser});
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'],
      });

      const id = await context.installExtension('/tmp/extension');

      assert.strictEqual(id, 'abcdef');
      sinon.assert.calledOnceWithExactly(
        browser.installExtension,
        '/tmp/extension',
      );
      assert.strictEqual(clock.countTimers(), 0);
    });

    it('leaves no deadline timer pending after an uninstall completes', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.uninstallExtension.resolves();
      const context = await createMockContext({browser});
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'],
      });

      await context.uninstallExtension('abcdef');

      sinon.assert.calledOnceWithExactly(browser.uninstallExtension, 'abcdef');
      assert.strictEqual(clock.countTimers(), 0);
    });

    it('reports an install past the deadline as possibly still completing', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.installExtension.returns(new Promise(() => {}));
      const context = await createMockContext({browser});
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'],
      });

      const assertion = assert.rejects(
        context.installExtension('/tmp/extension'),
        /may still complete/,
      );
      await clock.runAllAsync();
      await assertion;
    });

    it('reports an uninstall past the deadline with the retry hazard', async () => {
      const browser = createMockPuppeteerBrowser();
      browser.uninstallExtension.returns(new Promise(() => {}));
      const context = await createMockContext({browser});
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'],
      });

      const assertion = assert.rejects(
        context.uninstallExtension('abcdef'),
        /could not find extension/,
      );
      await clock.runAllAsync();
      await assertion;
    });
  });

  describe('tab targets and unloaded tabs', () => {
    it('deduplicates a tab target and its child page target', async () => {
      const pptrPage = createMockPuppeteerPage();
      const tabTarget = createMockPuppeteerTarget({
        page: pptrPage,
        type: TargetType.TAB,
        url: 'https://example.com',
      });
      const childPageTarget = createMockPuppeteerTarget({
        page: pptrPage,
        type: TargetType.PAGE,
        url: 'https://example.com',
        parent: tabTarget,
      });
      const context = await createMockContext({
        targets: [tabTarget, childPageTarget],
      });

      const pages = context.getPages();
      assert.strictEqual(pages.length, 1);
      assert.strictEqual(pages[0].target, tabTarget);
      context.dispose();
    });

    it('reuses the tab target key in newPage() without creating duplicates', async () => {
      const existingTab = createMockPuppeteerTarget({
        type: TargetType.TAB,
        url: 'https://existing.example.com',
      });
      const newPptrPage = createMockPuppeteerPage();
      const newTabTarget = createMockPuppeteerTarget({
        page: newPptrPage,
        type: TargetType.TAB,
        url: 'https://new.example.com',
      });
      const newChildPageTarget = createMockPuppeteerTarget({
        page: newPptrPage,
        type: TargetType.PAGE,
        url: 'https://new.example.com',
        parent: newTabTarget,
      });
      const browser = createMockPuppeteerBrowser();
      const targets: Target[] = [existingTab];
      browser.targets.callsFake(() => targets);
      browser.newPage.callsFake(async () => {
        targets.push(newTabTarget, newChildPageTarget);
        browser.emit('targetcreated', newTabTarget);
        browser.emit('targetcreated', newChildPageTarget);
        return newPptrPage;
      });

      const context = await createMockContext({
        browser,
        targets,
      });

      const created = await context.newPage();

      assert.strictEqual(created.target, newTabTarget);
      assert.strictEqual(context.getPages().length, 2);
      assert.strictEqual(
        context.getPages().filter(p => p.target === newTabTarget).length,
        1,
      );
      context.dispose();
    });

    it('exposes unloaded tab targets and prefers a loaded page for fallback selection', async () => {
      const unloadedTab = createMockPuppeteerTarget({
        type: TargetType.TAB,
        url: 'https://unloaded.example.com',
        isUnloaded: true,
      });
      const loadedTab = createMockPuppeteerTarget({
        type: TargetType.TAB,
        url: 'https://loaded.example.com',
      });
      const context = await createMockContext({
        targets: [unloadedTab, loadedTab],
      });

      const pages = context.getPages();
      assert.strictEqual(pages.length, 2);
      assert.strictEqual(pages[0].target, unloadedTab);
      assert.strictEqual(pages[0].isUnloaded(), true);
      assert.strictEqual(pages[1].target, loadedTab);
      assert.strictEqual(pages[1].isUnloaded(), false);
      assert.strictEqual(context.getSelectedMcpPage().target, loadedTab);
      sinon.assert.notCalled(unloadedTab.load);
      sinon.assert.notCalled(unloadedTab.page);
      context.dispose();
    });

    it('does not call init() on an unloaded tab during createPagesSnapshot()', async () => {
      const unloadedTab = createMockPuppeteerTarget({
        type: TargetType.TAB,
        url: 'https://unloaded.example.com',
        isUnloaded: true,
      });
      const context = await createMockContext({
        targets: [unloadedTab],
      });

      assert.strictEqual(context.getPages().length, 1);
      assert.strictEqual(context.getSelectedMcpPage().target, unloadedTab);
      assert.strictEqual(context.getSelectedMcpPage().isUnloaded(), true);
      sinon.assert.notCalled(unloadedTab.load);
      sinon.assert.notCalled(unloadedTab.page);
      sinon.assert.notCalled(unloadedTab.asPage);
      context.dispose();
    });

    it('requests tab targets in getTargetInfos()', async () => {
      const browser = createMockPuppeteerBrowser();
      const send = sinon.stub().resolves({
        targetInfos: [
          {
            targetId: 'tab-1',
            type: 'tab',
            title: 'Live Title',
            url: 'https://example.com',
            attached: true,
            canAccessOpener: false,
          },
        ],
      });
      Object.defineProperty(browser, '_connection', {value: {send}});
      const tabTarget = createMockPuppeteerTarget({
        type: TargetType.TAB,
        url: 'https://example.com',
      });
      const context = await createMockContext({
        browser,
        targets: [tabTarget],
      });

      const infos = await context.getTargetInfos();

      sinon.assert.calledOnceWithExactly(send, 'Target.getTargets', {
        filter: [{type: 'tab', exclude: false}, {}],
      });
      assert.strictEqual(infos.get('tab-1')?.title, 'Live Title');
      context.dispose();
    });
  });
});
