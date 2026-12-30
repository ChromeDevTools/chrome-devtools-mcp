// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import type {ChildProcess} from 'node:child_process';
import path from 'node:path';
import {text} from 'node:stream/consumers';
import {describe, it} from 'node:test';

import {BrowserManager} from '../../src/BrowserManager.js';
import {McpContext} from '../../src/McpContext.js';
import {McpResponse} from '../../src/McpResponse.js';
import {HeapSnapshotManager} from '../../src/processors/HeapSnapshotManager.js';
import {puppeteer} from '../../src/third_party/browser.js';
import {listPages} from '../../src/tools/pages.js';
import {TaskRunner} from '../../src/utils/TaskRunner.js';
import {withTimeout} from '../../src/utils/timeout.js';
import {createMockServerConfig} from '../mocks.js';
import {serverHooks} from '../server.js';
import {createTempDir, getExecutablePath, html} from '../utils.js';

const TAB_DISCARD_EXTENSION_PATH = path.resolve(
  'tests/tools/fixtures/extension-tab-discard',
);

async function terminateProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  await new Promise<void>(resolve => {
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
      }
      resolve();
    }, 3_000);
    proc.once('exit', onExit);
    try {
      proc.kill('SIGTERM');
    } catch {
      proc.off('exit', onExit);
      clearTimeout(timer);
      resolve();
    }
  });
}

describe('discarded tabs', () => {
  const server = serverHooks();

  // TODO: Enable once Puppeteer pins a Chrome build with unloaded-tab CDP
  // support (crrev.com/c/8757231 and crrev.com/c/8774568).
  it.skip('does not reload discarded tabs when connecting via MCP', async () => {
    const tabCount = 4;
    const expectedDiscarded = tabCount - 1;
    const requestedPaths: string[] = [];
    const discardDone = Promise.withResolvers<number>();
    void discardDone.promise.catch(() => undefined);

    for (let i = 0; i < tabCount; i++) {
      const routePath = `/tab-${i}`;
      server.addRoute(routePath, (req, res) => {
        requestedPaths.push(req.url ?? '');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 200;
        res.end(html`<h1>Tab ${i}</h1>`);
      });
    }

    server.addRoute('/discard-done', (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      void (async () => {
        try {
          const body = await text(req);
          res.statusCode = 200;
          res.end('ok');
          const parsed: unknown = JSON.parse(body);
          if (typeof parsed === 'object' && parsed !== null) {
            if ('error' in parsed && typeof parsed.error === 'string') {
              discardDone.reject(new Error(parsed.error));
              return;
            }
            if ('count' in parsed && typeof parsed.count === 'number') {
              discardDone.resolve(parsed.count);
              return;
            }
          }
          discardDone.reject(new Error(`Unexpected discard payload: ${body}`));
        } catch (err) {
          if (!res.writableEnded) {
            res.statusCode = 400;
            res.end('error');
          }
          discardDone.reject(
            err instanceof Error ? err : new Error(String(err)),
          );
        }
      })();
    });

    using userDataDir = createTempDir('chrome-devtools-discarded-tabs-');
    let chromeProcess: ChildProcess | null = null;
    let browserManager: BrowserManager | undefined;
    let context: McpContext | undefined;

    try {
      const setupBrowser = await puppeteer.launch({
        executablePath: await getExecutablePath(),
        userDataDir: userDataDir.path,
        headless: true,
        enableExtensions: true,
        pipe: false,
        args: ['--screen-info={3840x2160}'],
      });
      const wsEndpoint = setupBrowser.wsEndpoint();
      chromeProcess = setupBrowser.process();

      const extension = await setupBrowser.installExtension(
        TAB_DISCARD_EXTENSION_PATH,
      );
      const swTarget = await setupBrowser.waitForTarget(
        target =>
          target.type() === 'service_worker' &&
          target.url().includes(extension.id),
        {timeout: 10_000},
      );
      const worker = await swTarget.worker();
      assert.ok(worker, 'Extension service worker should be available');

      const [initialPage] = await setupBrowser.pages();
      // Open tabs so the last stays active and earlier ones can be discarded.
      for (let i = 0; i < tabCount; i++) {
        const page =
          i === 0 && initialPage ? initialPage : await setupBrowser.newPage();
        await page.goto(server.getRoute(`/tab-${i}`));
      }

      // Schedule discard after disconnect so zero DevTools clients are attached
      // when chrome.tabs.discard() runs.
      await worker.evaluate(
        (urlPrefix: string, doneUrl: string) => {
          const fn: unknown = Object.getOwnPropertyDescriptor(
            globalThis,
            'scheduleDiscardBackgroundTabs',
          )?.value;
          if (typeof fn !== 'function') {
            throw new Error('scheduleDiscardBackgroundTabs is not defined');
          }
          fn(urlPrefix, doneUrl);
        },
        server.baseUrl,
        server.getRoute('/discard-done'),
      );
      await setupBrowser.disconnect();

      const discardedCount = await withTimeout(discardDone.promise, {
        timeout: 15_000,
        message: 'Timed out waiting for tabs to discard',
      });
      assert.strictEqual(discardedCount, expectedDiscarded);

      // Reset request tracking right before MCP connects.
      requestedPaths.length = 0;

      const config = createMockServerConfig({wsEndpoint});
      const manager = new BrowserManager(config);
      browserManager = manager;
      const taskRunner = new TaskRunner();
      context = McpContext.create(undefined, {
        config,
        heapSnapshotManager: new HeapSnapshotManager(taskRunner),
        taskRunner,
        getBrowser: () => manager.ensureBrowser(),
      });

      await context.ensureBrowser();
      const response = new McpResponse(config);
      await listPages(config.resolved).handler({params: {}}, response, context);
      await response.handle(context);

      assert.deepStrictEqual(
        requestedPaths,
        [],
        'Connecting via MCP must not reload discarded tabs',
      );

      const loadedUrls = context.getPages().map(page => page.url());
      assert.deepStrictEqual(loadedUrls, [
        server.getRoute(`/tab-${tabCount - 1}`),
      ]);

      const unloadedTargets = context.browser
        .targets()
        .filter(target => target.isUnloaded());
      assert.strictEqual(unloadedTargets.length, expectedDiscarded);
    } finally {
      context?.dispose();
      try {
        await browserManager?.close();
      } finally {
        await terminateProcess(chromeProcess);
      }
    }
  });
});
