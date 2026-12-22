// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import crypto from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {Duplex} from 'node:stream';
import {finished} from 'node:stream/promises';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {AUTH_TOKEN_HEADER} from '../src/AuthTokenStore.js';
import {BrowserManager} from '../src/BrowserManager.js';
import {
  puppeteer,
  type Browser,
  type ConnectOptions,
} from '../src/third_party/browser.js';
import {flushLogs, saveLogsToFile} from '../src/utils/logger.js';
import {raceWithSignal} from '../src/utils/raceWithSignal.js';

import {
  createMockChildProcess,
  createMockPuppeteerBrowser,
  createMockPuppeteerTarget,
  createMockServerConfig,
} from './mocks.js';
import {serverHooks} from './server.js';
import {createTempDir, getExecutablePath} from './utils.js';

async function safeClose(browser: Browser) {
  try {
    await Promise.race([
      browser.close(),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error('timeout')), 2000),
      ),
    ]);
  } catch {
    browser.process()?.kill('SIGKILL');
  }
}

async function runWithRetry(fn: () => Promise<void>) {
  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await Promise.race([
        fn(),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('Test execution timeout exceeded')),
            20000,
          ),
        ),
      ]);
      return;
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      await new Promise(r => setTimeout(r, 500));
    }
  }
  throw lastError ?? new Error('Failed without an error');
}

describe('browser', () => {
  it('detects display does not crash', () => {
    BrowserManager.detectDisplay();
  });

  describe('BrowserManager', () => {
    it('preserves WebSocket connection credentials for Puppeteer while redacting logs', async () => {
      using dir = createTempDir('browser-log-redaction-');
      const logPath = path.join(dir.path, 'connect.log');
      const logFile = saveLogsToFile(logPath);
      const pptrBrowser = createMockPuppeteerBrowser();
      const connectStub = sinon
        .stub(puppeteer, 'connect')
        .resolves(pptrBrowser);
      const endpoint =
        'wss://user:password@browser.example/devtools/browser/test?token=WS_SECRET_123';
      const headers = {
        Authorization: 'Bearer HEADER_SECRET_456',
        'X-Test': 'visible',
      };
      const manager = new BrowserManager(
        createMockServerConfig({wsEndpoint: endpoint, wsHeaders: headers}),
      );

      try {
        await manager.ensureBrowser();

        sinon.assert.calledOnceWithMatch(connectStub, {
          browserWSEndpoint: endpoint,
          wsOptions: {headers},
        });
        assert.deepStrictEqual(
          connectStub.firstCall.args[0].wsOptions?.headers,
          headers,
        );
        await manager.close();
      } finally {
        await flushLogs(logFile);
      }

      const logContent = fs.readFileSync(logPath, 'utf8');
      assert.ok(logContent.includes('Connecting Puppeteer to '));
      assert.ok(logContent.includes('"Authorization":"[REDACTED]"'));
      assert.ok(logContent.includes('"X-Test":"[REDACTED]"'));
      for (const secret of [
        'password',
        'WS_SECRET_123',
        'HEADER_SECRET_456',
        'visible',
      ]) {
        assert.ok(!logContent.includes(secret));
      }
    });

    it('launches a browser when no connect options are set and closes it on close()', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon.stub(puppeteer, 'launch').resolves(pptrBrowser);
      const connectStub = sinon.stub(puppeteer, 'connect');

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
        channel: 'canary',
        proxyServer: 'http://localhost:8080',
        chromeArg: ['--custom-arg'],
      });
      const manager = new BrowserManager(args);

      const browser1 = await manager.ensureBrowser();
      const browser2 = await manager.ensureBrowser();

      assert.strictEqual(browser1, pptrBrowser);
      assert.strictEqual(browser2, pptrBrowser);
      sinon.assert.calledOnce(launchStub);
      sinon.assert.notCalled(connectStub);
      sinon.assert.calledWithMatch(launchStub, {
        channel: 'chrome-canary',
        headless: true,
        args: [
          '--custom-arg',
          '--proxy-server=http://localhost:8080',
          '--hide-crash-restore-bubble',
          '--screen-info={3840x2160}',
        ],
      });

      await manager.close();
      sinon.assert.calledOnceWithExactly(pptrBrowser.close);
      sinon.assert.notCalled(pptrBrowser.disconnect);
    });

    it('reads updated network restrictions from ServerConfig when launching', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon.stub(puppeteer, 'launch').resolves(pptrBrowser);
      const config = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(config);
      config.commit(
        createMockServerConfig({
          headless: true,
          isolated: true,
          blockedUrlPattern: ['https://blocked.example.com/*'],
        }),
      );

      await manager.ensureBrowser();

      sinon.assert.calledOnceWithMatch(launchStub, {
        blocklist: ['https://blocked.example.com/*'],
        allowlist: undefined,
      });
      await manager.close();
    });

    it('does not pass a channel to Puppeteer when executablePath is set', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon.stub(puppeteer, 'launch').resolves(pptrBrowser);

      const args = createMockServerConfig({
        isolated: true,
        channel: 'stable',
        executablePath: '/path/to/chrome',
      });
      const manager = new BrowserManager(args);

      await manager.ensureBrowser();

      sinon.assert.calledOnceWithMatch(launchStub, {
        channel: undefined,
        executablePath: '/path/to/chrome',
      });
    });

    it('disables Puppeteer signal handlers so close() can shut the browser down gracefully', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon.stub(puppeteer, 'launch').resolves(pptrBrowser);
      const manager = new BrowserManager(
        createMockServerConfig({isolated: true}),
      );

      await manager.ensureBrowser();

      sinon.assert.calledOnceWithMatch(launchStub, {
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
    });

    it('disables following symlinks in Puppeteer before launching', async () => {
      const setFollowSymlinksStub = sinon.stub(puppeteer, 'setFollowSymlinks');
      const launchStub = sinon
        .stub(puppeteer, 'launch')
        .resolves(createMockPuppeteerBrowser());
      const manager = new BrowserManager(
        createMockServerConfig({isolated: true}),
      );

      await manager.ensureBrowser();

      sinon.assert.calledOnceWithExactly(setFollowSymlinksStub, false);
      sinon.assert.callOrder(setFollowSymlinksStub, launchStub);
    });

    it('disables following symlinks in Puppeteer before connecting', async () => {
      const setFollowSymlinksStub = sinon.stub(puppeteer, 'setFollowSymlinks');
      const connectStub = sinon
        .stub(puppeteer, 'connect')
        .resolves(createMockPuppeteerBrowser());
      const manager = new BrowserManager(
        createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
      );

      await manager.ensureBrowser();

      sinon.assert.calledOnceWithExactly(setFollowSymlinksStub, false);
      sinon.assert.callOrder(setFollowSymlinksStub, connectStub);
    });

    it('connects to a browser when browserUrl is set and disconnects on close()', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon.stub(puppeteer, 'launch');
      const connectStub = sinon
        .stub(puppeteer, 'connect')
        .resolves(pptrBrowser);

      const args = createMockServerConfig({
        browserUrl: 'http://127.0.0.1:9222',
        channel: 'stable',
      });
      const manager = new BrowserManager(args);

      const browser = await manager.ensureBrowser();

      assert.strictEqual(browser, pptrBrowser);
      sinon.assert.calledOnce(connectStub);
      sinon.assert.notCalled(launchStub);
      sinon.assert.calledWithMatch(connectStub, {
        browserURL: 'http://127.0.0.1:9222',
      });

      await manager.close();
      sinon.assert.calledOnceWithExactly(pptrBrowser.disconnect);
      sinon.assert.notCalled(pptrBrowser.close);
    });

    describe('connect retries', () => {
      const transient = (code = 'ECONNREFUSED') =>
        Object.assign(new Error(`connect ${code} 127.0.0.1:9222`), {code});

      it('rejects the handshake when endpoint discovery exhausts the deadline', async () => {
        const now = sinon.stub(performance, 'now').returns(0);
        sinon.stub(globalThis, 'fetch').callsFake(async () => {
          now.returns(1_000);
          return Response.json({
            webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/test',
          });
        });
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        await assert.rejects(manager.ensureBrowser(1_000), error => {
          assert.ok(error instanceof Error && error.cause instanceof Error);
          assert.strictEqual(
            error.cause.message,
            'Browser connection timed out before starting the WebSocket handshake.',
          );
          return true;
        });
      });

      it('skips backoff when the delay would reach the deadline', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'performance'],
        });
        const failure = transient();
        const connect = sinon.stub(puppeteer, 'connect').rejects(failure);
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const rejection = assert.rejects(manager.ensureBrowser(250), {
          cause: failure,
        });
        await clock.tickAsync(0);
        assert.strictEqual(clock.countTimers(), 0);
        await rejection;
        sinon.assert.calledOnce(connect);
      });

      it('skips endpoint discovery when backoff wakes up after the deadline', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const now = sinon.stub(performance, 'now').returns(0);
        const fetch = sinon.stub(globalThis, 'fetch').rejects(transient());
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const rejection = assert.rejects(manager.ensureBrowser(300));
        await clock.tickAsync(0);
        assert.strictEqual(clock.countTimers(), 1);
        now.returns(301);
        await clock.tickAsync(250);
        await rejection;
        sinon.assert.calledOnce(fetch);
      });

      it('retries a --browserUrl fetch failure and then succeeds', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const pptrBrowser = createMockPuppeteerBrowser();
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .onFirstCall()
          .rejects(
            new TypeError('Failed to fetch browser webSocket URL', {
              cause: new TypeError('fetch failed', {cause: transient()}),
            }),
          )
          .onSecondCall()
          .resolves(pptrBrowser);
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const ensurePromise = manager.ensureBrowser();
        await clock.tickAsync(249);
        sinon.assert.calledOnce(connectStub);

        await clock.tickAsync(1);
        assert.strictEqual(await ensurePromise, pptrBrowser);
        sinon.assert.calledTwice(connectStub);
      });

      it('retries a ws ErrorEvent wrapping an all-transient AggregateError', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const pptrBrowser = createMockPuppeteerBrowser();
        const errorEvent = {
          type: 'error',
          message: '',
          error: new AggregateError([transient(), transient('ECONNRESET')], ''),
        };
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .onFirstCall()
          .rejects(errorEvent)
          .onSecondCall()
          .resolves(pptrBrowser);
        const manager = new BrowserManager(
          createMockServerConfig({wsEndpoint: 'ws://127.0.0.1:9222/devtools'}),
        );

        const ensurePromise = manager.ensureBrowser();
        await clock.tickAsync(250);
        assert.strictEqual(await ensurePromise, pptrBrowser);
        sinon.assert.calledTwice(connectStub);
      });

      it('surfaces the last transient error after 3 attempts with exponential backoff', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .rejects(transient());
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const rejection = assert.rejects(manager.ensureBrowser(), err => {
          assert.ok(err instanceof Error);
          assert.ok(err.cause instanceof Error);
          assert.match(err.cause.message, /ECONNREFUSED/);
          return true;
        });

        await clock.tickAsync(249);
        sinon.assert.calledOnce(connectStub);

        await clock.tickAsync(1);
        sinon.assert.calledTwice(connectStub);

        await clock.tickAsync(499);
        sinon.assert.calledTwice(connectStub);

        await clock.tickAsync(1);
        await rejection;
        sinon.assert.calledThrice(connectStub);
      });

      for (const [name, error] of [
        ['an invalid URL', new TypeError('Invalid URL')],
        [
          'a denied consent (403)',
          new Error('Unexpected server response: 403'),
        ],
        [
          'a permanent root cause under a transient wrapper',
          new Error('WebSocket connection failed', {
            cause: Object.assign(new Error('Permission denied'), {
              code: 'EACCES',
            }),
          }),
        ],
        [
          'a mixed AggregateError',
          new AggregateError(
            [transient(), new Error('Unexpected server response: 403')],
            '',
          ),
        ],
      ] as const) {
        it(`does not retry ${name}`, async () => {
          const connectStub = sinon.stub(puppeteer, 'connect').rejects(error);
          const manager = new BrowserManager(
            createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
          );

          await assert.rejects(manager.ensureBrowser());
          sinon.assert.calledOnce(connectStub);
        });
      }

      it('stops retrying when closed during backoff', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .rejects(transient());
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const rejection = assert.rejects(manager.ensureBrowser());
        await clock.tickAsync(100);
        sinon.assert.calledOnce(connectStub);
        assert.strictEqual(clock.countTimers(), 1);

        const closePromise = manager.close();
        await clock.tickAsync(150);

        await Promise.all([rejection, closePromise]);
        sinon.assert.calledOnce(connectStub);
      });

      it('stops retrying when abandoned during backoff', async () => {
        const clock = sinon.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout'],
        });
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .rejects(transient());
        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const rejection = assert.rejects(manager.ensureBrowser());
        await clock.tickAsync(100);
        sinon.assert.calledOnce(connectStub);
        assert.strictEqual(clock.countTimers(), 1);

        manager.abandonPendingAttempt();
        await clock.tickAsync(150);

        await rejection;
        sinon.assert.calledOnce(connectStub);
      });
    });

    it('closes an unanswered autoConnect handshake at the deadline and opens a new one on the next call', async () => {
      using userDataDir = createTempDir('auto-connect-deadline-');
      await using endpoint = http.createServer();
      const sockets = new Set<Duplex>();
      const firstSocketClosed = Promise.withResolvers<void>();
      const signal = AbortSignal.timeout(10_000);
      let upgrades = 0;
      async function expectHandshakeError(
        connection: Promise<Browser>,
        message: string,
      ): Promise<void> {
        await assert.rejects(raceWithSignal(connection, signal), error => {
          assert.ok(error instanceof Error);
          const cause: unknown = error.cause;
          assert.ok(cause && typeof cause === 'object' && 'message' in cause);
          assert.strictEqual(cause.message, message);
          return true;
        });
      }
      endpoint.on('upgrade', (_request, socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        if (++upgrades === 1) {
          // Leave the upgrade unanswered, as if the consent prompt is open.
          socket.once('end', () => socket.end());
          socket.once('close', firstSocketClosed.resolve);
          socket.resume();
          return;
        }
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
      });

      try {
        endpoint.listen(0, '127.0.0.1');
        await once(endpoint, 'listening', {signal});
        const address = endpoint.address();
        assert.ok(address && typeof address === 'object');
        await fs.promises.writeFile(
          path.join(userDataDir.path, 'DevToolsActivePort'),
          `${address.port}\n/devtools/browser/test`,
        );
        const manager = new BrowserManager(
          createMockServerConfig({
            autoConnect: true,
            userDataDir: userDataDir.path,
          }),
          {authTokensFilePath: null},
        );

        await expectHandshakeError(
          manager.ensureBrowser(performance.now() + 1_000),
          'Opening handshake has timed out',
        );
        await raceWithSignal(firstSocketClosed.promise, signal);
        await expectHandshakeError(
          manager.ensureBrowser(),
          'Unexpected server response: 403',
        );
        assert.strictEqual(upgrades, 2);
      } finally {
        for (const socket of sockets) {
          socket.destroy();
        }
      }
    });

    it('enables WebSocket keep-alive and passes wsHeaders when connecting', async () => {
      const connectStub = sinon
        .stub(puppeteer, 'connect')
        .resolves(createMockPuppeteerBrowser());

      const args = createMockServerConfig({
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        wsHeaders: {Authorization: 'Bearer token'},
      });
      await new BrowserManager(args).ensureBrowser();

      sinon.assert.calledWithMatch(connectStub, {
        browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        wsOptions: {
          keepAlive: true,
          headers: {Authorization: 'Bearer token'},
        },
      });
    });

    for (const categoryExtensions of [false, true]) {
      it(`${categoryExtensions ? 'keeps' : 'drops'} extension targets when connecting with categoryExtensions=${categoryExtensions}`, async () => {
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .resolves(createMockPuppeteerBrowser());

        const args = createMockServerConfig({
          browserUrl: 'http://127.0.0.1:9222',
          categoryExtensions,
        });
        await new BrowserManager(args).ensureBrowser();

        const {targetFilter} = connectStub.firstCall.args[0];
        assert.ok(targetFilter);
        const target = createMockPuppeteerTarget({
          url: 'chrome-extension://abcdefgh/popup.html',
        });
        assert.strictEqual(targetFilter(target), categoryExtensions);
      });
    }

    it('deduplicates concurrent ensureBrowser() calls while launch is in-flight', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const {promise, resolve} = Promise.withResolvers<Browser>();
      const launchStub = sinon.stub(puppeteer, 'launch').returns(promise);

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(args);

      const call1 = manager.ensureBrowser();
      const call2 = manager.ensureBrowser();

      resolve(pptrBrowser);
      const [browser1, browser2] = await Promise.all([call1, call2]);

      assert.strictEqual(browser1, pptrBrowser);
      assert.strictEqual(browser2, pptrBrowser);
      sinon.assert.calledOnce(launchStub);
    });

    it('clears pending state on launch failure so subsequent ensureBrowser() retries', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStub = sinon
        .stub(puppeteer, 'launch')
        .onFirstCall()
        .rejects(new Error('launch failed'))
        .onSecondCall()
        .resolves(pptrBrowser);

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(args);

      await assert.rejects(manager.ensureBrowser(), /launch failed/);
      const browser = await manager.ensureBrowser();

      assert.strictEqual(browser, pptrBrowser);
      sinon.assert.calledTwice(launchStub);
    });

    it('reconnects when existing browser is no longer connected', async () => {
      const pptrBrowser1 = createMockPuppeteerBrowser();
      const pptrBrowser2 = createMockPuppeteerBrowser();
      let isConnected = true;
      sinon.stub(pptrBrowser1, 'connected').get(() => isConnected);

      const launchStub = sinon
        .stub(puppeteer, 'launch')
        .onFirstCall()
        .resolves(pptrBrowser1)
        .onSecondCall()
        .resolves(pptrBrowser2);

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(args);

      const first = await manager.ensureBrowser();
      assert.strictEqual(first, pptrBrowser1);

      isConnected = false;
      const second = await manager.ensureBrowser();
      assert.strictEqual(second, pptrBrowser2);
      sinon.assert.calledTwice(launchStub);
    });

    it('keeps the log file open when a launched browser exits', async () => {
      using dir = createTempDir('browser-log-file-');
      const logPath = path.join(dir.path, 'browser.log');
      const logFile = fs.createWriteStream(logPath);
      const firstProcess = createMockChildProcess();
      const secondProcess = createMockChildProcess();
      const firstBrowser = createMockPuppeteerBrowser();
      const secondBrowser = createMockPuppeteerBrowser();
      firstBrowser.process.returns(firstProcess);
      secondBrowser.process.returns(secondProcess);
      sinon
        .stub(puppeteer, 'launch')
        .onFirstCall()
        .resolves(firstBrowser)
        .onSecondCall()
        .resolves(secondBrowser);
      const manager = new BrowserManager(
        createMockServerConfig({headless: true, isolated: true}),
        {logFile},
      );

      try {
        await manager.ensureBrowser();
        firstProcess.stdout.end('first stdout\n');
        firstProcess.stderr.end('first stderr\n');
        await Promise.all([
          finished(firstProcess.stdout),
          finished(firstProcess.stderr),
        ]);
        assert.strictEqual(logFile.writableEnded, false);

        firstBrowser.emit('disconnected', undefined);
        await manager.ensureBrowser();
        secondProcess.stdout.end('second stdout\n');
        secondProcess.stderr.end('second stderr\n');
        await Promise.all([
          finished(secondProcess.stdout),
          finished(secondProcess.stderr),
        ]);
      } finally {
        await manager.close();
        logFile.end();
        await finished(logFile);
      }

      assert.deepStrictEqual(
        fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).sort(),
        ['first stderr', 'first stdout', 'second stderr', 'second stdout'],
      );
    });

    it('waits for in-flight launch, closes browser, and rejects ensureBrowser() when close() is called mid-launch', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const launchStarted = Promise.withResolvers<void>();
      const launchDeferred = Promise.withResolvers<Browser>();
      const closeDeferred = Promise.withResolvers<void>();
      const launchStub = sinon.stub(puppeteer, 'launch').callsFake(() => {
        launchStarted.resolve();
        return launchDeferred.promise;
      });
      let browserClosed = false;
      pptrBrowser.close.callsFake(async () => {
        await closeDeferred.promise;
        browserClosed = true;
      });

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(args);

      const ensurePromise1 = manager.ensureBrowser();
      await launchStarted.promise;

      const ensurePromise2 = manager.ensureBrowser();
      const closePromise = manager.close();

      launchDeferred.resolve(pptrBrowser);
      closeDeferred.resolve();

      await Promise.all([
        assert.rejects(ensurePromise1, err => {
          assert.strictEqual(browserClosed, true);
          assert.match(String(err), /Browser was closed while initializing/);
          return true;
        }),
        assert.rejects(ensurePromise2, err => {
          assert.strictEqual(browserClosed, true);
          assert.match(String(err), /Browser was closed while initializing/);
          return true;
        }),
        closePromise,
      ]);

      sinon.assert.calledOnce(launchStub);
      sinon.assert.calledOnceWithExactly(pptrBrowser.close);
    });

    it('rejects ensureBrowser() without launching a new browser when called while close() is in flight', async () => {
      const pptrBrowser = createMockPuppeteerBrowser();
      const closeStarted = Promise.withResolvers<void>();
      const closeDeferred = Promise.withResolvers<void>();
      const launchStub = sinon.stub(puppeteer, 'launch').resolves(pptrBrowser);
      pptrBrowser.close.callsFake(() => {
        closeStarted.resolve();
        return closeDeferred.promise;
      });

      const args = createMockServerConfig({
        headless: true,
        isolated: true,
      });
      const manager = new BrowserManager(args);

      const browser = await manager.ensureBrowser();
      assert.strictEqual(browser, pptrBrowser);

      const closePromise = manager.close();
      await closeStarted.promise;

      const ensurePromise = manager.ensureBrowser();
      closeDeferred.resolve();

      await Promise.all([
        assert.rejects(ensurePromise, /Browser was closed while initializing/),
        closePromise,
      ]);

      sinon.assert.calledOnce(launchStub);
      sinon.assert.calledOnceWithExactly(pptrBrowser.close);
    });

    describe('push-based disconnect eviction', () => {
      it('proactively evicts a disconnected browser without waiting for a lazy connected check', async () => {
        const firstBrowser = createMockPuppeteerBrowser();
        const secondBrowser = createMockPuppeteerBrowser();
        const launchStub = sinon
          .stub(puppeteer, 'launch')
          .onFirstCall()
          .resolves(firstBrowser)
          .onSecondCall()
          .resolves(secondBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({headless: true, isolated: true}),
        );

        const first = await manager.ensureBrowser();
        assert.strictEqual(first, firstBrowser);

        firstBrowser.emit('disconnected', undefined);

        // The mock's `connected` getter still reports true — proves the next
        // ensureBrowser() reconnected because of the push-based eviction,
        // not because a lazy `!browser.connected` check caught it.
        assert.strictEqual(firstBrowser.connected, true);

        const second = await manager.ensureBrowser();
        assert.strictEqual(second, secondBrowser);
        sinon.assert.calledTwice(launchStub);
      });

      it('does not evict the current browser when disconnected fires on an already-superseded one', async () => {
        const oldBrowser = createMockPuppeteerBrowser();
        const newBrowser = createMockPuppeteerBrowser();
        let oldConnected = true;
        sinon.stub(oldBrowser, 'connected').get(() => oldConnected);
        const launchStub = sinon
          .stub(puppeteer, 'launch')
          .onFirstCall()
          .resolves(oldBrowser)
          .onSecondCall()
          .resolves(newBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({headless: true, isolated: true}),
        );

        const first = await manager.ensureBrowser();
        assert.strictEqual(first, oldBrowser);

        oldConnected = false;
        const second = await manager.ensureBrowser();
        assert.strictEqual(second, newBrowser);

        oldBrowser.emit('disconnected', undefined);

        const third = await manager.ensureBrowser();
        assert.strictEqual(third, newBrowser);
        sinon.assert.calledTwice(launchStub);
      });

      it('disconnects an already-cached connected browser when abandoned', async () => {
        const firstBrowser = createMockPuppeteerBrowser();
        const secondBrowser = createMockPuppeteerBrowser();
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .onFirstCall()
          .resolves(firstBrowser)
          .onSecondCall()
          .resolves(secondBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const first = await manager.ensureBrowser();
        assert.strictEqual(first, firstBrowser);

        manager.abandonPendingAttempt();

        sinon.assert.calledOnceWithExactly(firstBrowser.disconnect);
        sinon.assert.notCalled(firstBrowser.close);

        const second = await manager.ensureBrowser();
        assert.strictEqual(second, secondBrowser);
        sinon.assert.calledTwice(connectStub);
      });
    });

    describe('abandonPendingAttempt', () => {
      it('discards a connect() resolution that arrives after being abandoned, and a fresh call still succeeds', async () => {
        const abandonedBrowser = createMockPuppeteerBrowser();
        const freshBrowser = createMockPuppeteerBrowser();
        const connectStarted = Promise.withResolvers<void>();
        const connectDeferred = Promise.withResolvers<Browser>();
        const connectStub = sinon
          .stub(puppeteer, 'connect')
          .onFirstCall()
          .callsFake(() => {
            connectStarted.resolve();
            return connectDeferred.promise;
          })
          .onSecondCall()
          .resolves(freshBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({browserUrl: 'http://127.0.0.1:9222'}),
        );

        const ensurePromise1 = manager.ensureBrowser();
        await connectStarted.promise;

        manager.abandonPendingAttempt();
        const ensurePromise2 = manager.ensureBrowser();

        connectDeferred.resolve(abandonedBrowser);

        await assert.rejects(
          ensurePromise1,
          /Connection attempt was abandoned before it completed/,
        );
        assert.strictEqual(await ensurePromise2, freshBrowser);

        sinon.assert.calledOnceWithExactly(abandonedBrowser.disconnect);
        sinon.assert.notCalled(freshBrowser.disconnect);
        sinon.assert.calledTwice(connectStub);
      });

      it('discards a launch() resolution that arrives after being abandoned, and a fresh call still succeeds', async () => {
        const abandonedBrowser = createMockPuppeteerBrowser();
        const freshBrowser = createMockPuppeteerBrowser();
        const launchStarted = Promise.withResolvers<void>();
        const launchDeferred = Promise.withResolvers<Browser>();
        const launchStub = sinon
          .stub(puppeteer, 'launch')
          .onFirstCall()
          .callsFake(() => {
            launchStarted.resolve();
            return launchDeferred.promise;
          })
          .onSecondCall()
          .resolves(freshBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({headless: true, isolated: true}),
        );

        const ensurePromise1 = manager.ensureBrowser();
        await launchStarted.promise;

        manager.abandonPendingAttempt();
        const ensurePromise2 = manager.ensureBrowser();

        launchDeferred.resolve(abandonedBrowser);

        await assert.rejects(
          ensurePromise1,
          /Connection attempt was abandoned before it completed/,
        );
        assert.strictEqual(await ensurePromise2, freshBrowser);

        sinon.assert.calledOnceWithExactly(abandonedBrowser.close);
        sinon.assert.notCalled(freshBrowser.close);
        sinon.assert.calledTwice(launchStub);
      });

      it('discards a queued attempt whose own timeout fires while still waiting for the mutex', async () => {
        const firstBrowser = createMockPuppeteerBrowser();
        const launchStarted = Promise.withResolvers<void>();
        const launchDeferred = Promise.withResolvers<Browser>();
        const launchStub = sinon.stub(puppeteer, 'launch').callsFake(() => {
          launchStarted.resolve();
          return launchDeferred.promise;
        });

        const manager = new BrowserManager(
          createMockServerConfig({headless: true, isolated: true}),
        );

        const ensurePromise1 = manager.ensureBrowser();
        await launchStarted.promise;

        // Abandon call 1's own caller while its launch() is still pending
        // and still holding #mutex.
        manager.abandonPendingAttempt();

        // #initPromise was just cleared, so this starts a genuinely new
        // #ensureBrowserLocked() call that queues on #mutex (call 1 hasn't
        // released it yet) instead of sharing call 1's promise.
        const ensurePromise2 = manager.ensureBrowser();
        // Abandon call 2's own caller too, while call 2 is still queued
        // waiting for #mutex — the exact race being guarded against: call 2
        // must not silently adopt this rotation as its own baseline once it
        // gets the lock.
        manager.abandonPendingAttempt();

        launchDeferred.resolve(firstBrowser);

        await assert.rejects(
          ensurePromise1,
          /Connection attempt was abandoned before it completed/,
        );
        await assert.rejects(
          ensurePromise2,
          /Connection attempt was abandoned before it completed/,
        );

        // Call 2 was already abandoned before it ever reached the front of
        // #mutex, so it must bail immediately instead of starting (and then
        // silently keeping) a second, unwanted browser.
        sinon.assert.calledOnce(launchStub);
        sinon.assert.calledOnceWithExactly(firstBrowser.close);
      });

      it('forgets the already-cached browser when abandoned after ensureBrowser() already resolved', async () => {
        const firstBrowser = createMockPuppeteerBrowser();
        const secondBrowser = createMockPuppeteerBrowser();
        const launchStub = sinon
          .stub(puppeteer, 'launch')
          .onFirstCall()
          .resolves(firstBrowser)
          .onSecondCall()
          .resolves(secondBrowser);

        const manager = new BrowserManager(
          createMockServerConfig({headless: true, isolated: true}),
        );

        const first = await manager.ensureBrowser();
        assert.strictEqual(first, firstBrowser);

        // Simulates a getContext()-level timeout firing after ensureBrowser()
        // had already resolved — e.g. McpContext.ensureBrowser()'s own CDP
        // initialization hanging on a transport that died silently. Token
        // rotation alone wouldn't help here: there's no in-flight
        // connect()/launch() left to discard, #browser is already cached.
        manager.abandonPendingAttempt();

        sinon.assert.calledOnceWithExactly(firstBrowser.close);

        const second = await manager.ensureBrowser();
        assert.strictEqual(second, secondBrowser);
        sinon.assert.calledTwice(launchStub);
      });
    });

    it('includes remote debugging hint and preserves cause when autoConnect fails without userDataDir', async () => {
      const enoentError = Object.assign(
        new Error(
          "ENOENT: no such file or directory, open '/Users/test/Library/Application Support/Google/Chrome/DevToolsActivePort'",
        ),
        {code: 'ENOENT'},
      );
      const puppeteerError = new Error(
        'Could not find DevToolsActivePort for chrome at /Users/test/Library/Application Support/Google/Chrome/DevToolsActivePort',
        {cause: enoentError},
      );
      sinon.stub(puppeteer, 'connect').rejects(puppeteerError);

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          channel: 'stable',
        }),
        {authTokensFilePath: null},
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          'Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.',
        );
        assert.strictEqual(err.cause, puppeteerError);
        return true;
      });
    });

    it('explains macOS Files & Folders permission when autoConnect is denied reading DevToolsActivePort without userDataDir', async () => {
      sinon.stub(os, 'platform').returns('darwin');
      const epermError = Object.assign(
        new Error(
          "EPERM: operation not permitted, open '/Users/test/Library/Application Support/Google/Chrome/DevToolsActivePort'",
        ),
        {code: 'EPERM'},
      );
      const puppeteerError = new Error(
        'Could not read DevToolsActivePort for chrome at /Users/test/Library/Application Support/Google/Chrome/DevToolsActivePort: permission denied',
        {cause: epermError},
      );
      sinon.stub(puppeteer, 'connect').rejects(puppeteerError);

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          channel: 'stable',
        }),
        {authTokensFilePath: null},
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          'Could not connect to Chrome: macOS blocked reading DevToolsActivePort. Grant the host application (such as your terminal or IDE) access to Google Chrome in System Settings > Privacy & Security > Files & Folders, then try again.',
        );
        assert.strictEqual(err.cause, puppeteerError);
        return true;
      });
    });

    it('explains file permissions when autoConnect is denied reading DevToolsActivePort on non-macOS', async () => {
      sinon.stub(os, 'platform').returns('linux');
      const eaccesError = Object.assign(
        new Error(
          "EACCES: permission denied, open '/home/test/.config/google-chrome/DevToolsActivePort'",
        ),
        {code: 'EACCES'},
      );
      const puppeteerError = new Error(
        'Could not read DevToolsActivePort for chrome at /home/test/.config/google-chrome/DevToolsActivePort: permission denied',
        {cause: eaccesError},
      );
      sinon.stub(puppeteer, 'connect').rejects(puppeteerError);

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          channel: 'stable',
        }),
        {authTokensFilePath: null},
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          'Could not connect to Chrome: reading DevToolsActivePort was denied by file permissions. Check that the current user can read the Chrome profile directory, then try again.',
        );
        assert.strictEqual(err.cause, puppeteerError);
        return true;
      });
    });

    it('explains macOS Files & Folders permission when reading DevToolsActivePort in userDataDir fails with EPERM', async () => {
      sinon.stub(os, 'platform').returns('darwin');
      const userDataDir = '/Users/test/custom-chrome-profile';
      const epermError = Object.assign(
        new Error(
          `EPERM: operation not permitted, open '${userDataDir}/DevToolsActivePort'`,
        ),
        {code: 'EPERM'},
      );
      sinon.stub(fs.promises, 'readFile').rejects(epermError);
      const connectStub = sinon.stub(puppeteer, 'connect');

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          userDataDir,
        }),
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          `Could not connect to Chrome in ${userDataDir}: macOS blocked reading DevToolsActivePort. Grant the host application (such as your terminal or IDE) access to Google Chrome in System Settings > Privacy & Security > Files & Folders, then try again.`,
        );
        assert.strictEqual(err.cause, epermError);
        return true;
      });
      sinon.assert.notCalled(connectStub);
    });

    it('explains file permissions on darwin with EACCES when reading DevToolsActivePort in userDataDir fails', async () => {
      sinon.stub(os, 'platform').returns('darwin');
      const userDataDir = '/Users/test/custom-chrome-profile';
      const eaccesError = Object.assign(
        new Error(
          `EACCES: permission denied, open '${userDataDir}/DevToolsActivePort'`,
        ),
        {code: 'EACCES'},
      );
      sinon.stub(fs.promises, 'readFile').rejects(eaccesError);
      const connectStub = sinon.stub(puppeteer, 'connect');

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          userDataDir,
        }),
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          `Could not connect to Chrome in ${userDataDir}: reading DevToolsActivePort was denied by file permissions. Check that the current user can read the Chrome profile directory, then try again.`,
        );
        assert.strictEqual(err.cause, eaccesError);
        return true;
      });
      sinon.assert.notCalled(connectStub);
    });

    it('explains file permissions when reading DevToolsActivePort in userDataDir fails with EACCES on non-macOS', async () => {
      sinon.stub(os, 'platform').returns('linux');
      const userDataDir = '/home/test/custom-chrome-profile';
      const eaccesError = Object.assign(
        new Error(
          `EACCES: permission denied, open '${userDataDir}/DevToolsActivePort'`,
        ),
        {code: 'EACCES'},
      );
      sinon.stub(fs.promises, 'readFile').rejects(eaccesError);
      const connectStub = sinon.stub(puppeteer, 'connect');

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          userDataDir,
        }),
      );

      await assert.rejects(manager.ensureBrowser(), err => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          `Could not connect to Chrome in ${userDataDir}: reading DevToolsActivePort was denied by file permissions. Check that the current user can read the Chrome profile directory, then try again.`,
        );
        assert.strictEqual(err.cause, eaccesError);
        return true;
      });
      sinon.assert.notCalled(connectStub);
    });
  });

  describe('rootSandboxLaunchError', () => {
    const targetClosed = new Error(
      'Protocol error (Target.setDiscoverTargets): Target closed',
    );

    it('explains an opaque launch failure when running as root', () => {
      const error = BrowserManager.rootSandboxLaunchError(targetClosed, [], 0);
      assert.ok(error);
      assert.match(error.message, /non-root user/);
      assert.match(error.message, /pptr\.dev\/troubleshooting/);
      // The original failure stays visible so unrelated errors are not masked.
      assert.match(error.message, /Target closed/);
      assert.strictEqual(error.cause, targetClosed);
    });

    it('does not explain failures when not running as root', () => {
      assert.strictEqual(
        BrowserManager.rootSandboxLaunchError(targetClosed, [], 1000),
        undefined,
      );
    });

    it('does not explain failures on platforms without uids', () => {
      assert.strictEqual(
        BrowserManager.rootSandboxLaunchError(targetClosed, [], undefined),
        undefined,
      );
    });

    it('does not explain failures when the sandbox is already disabled', () => {
      assert.strictEqual(
        BrowserManager.rootSandboxLaunchError(
          targetClosed,
          ['--no-sandbox'],
          0,
        ),
        undefined,
      );
      assert.strictEqual(
        BrowserManager.rootSandboxLaunchError(
          targetClosed,
          ['--no-sandbox=true'],
          0,
        ),
        undefined,
      );
    });

    it('is not fooled by unrelated arguments that start the same', () => {
      assert.ok(
        BrowserManager.rootSandboxLaunchError(
          targetClosed,
          ['--no-sandbox-and-elevated'],
          0,
        ),
      );
      assert.ok(
        BrowserManager.rootSandboxLaunchError(
          targetClosed,
          ['--disable-setuid-sandbox'],
          0,
        ),
      );
    });
  });

  describe('missingDisplayLaunchError', () => {
    const missingXServer = new Error(
      'Missing X server to start the headful browser. Either set headless ' +
        'to true or use xvfb-run to run your Puppeteer script.',
    );

    it('names --headless when a headed launch has no X server', () => {
      const error = BrowserManager.missingDisplayLaunchError(
        missingXServer,
        false,
      );
      assert.ok(error);
      assert.match(error.message, /--headless/);
      assert.match(error.message, /Missing X server/);
      assert.strictEqual(error.cause, missingXServer);
    });

    it('does not explain failures in headless mode', () => {
      assert.strictEqual(
        BrowserManager.missingDisplayLaunchError(missingXServer, true),
        undefined,
      );
    });

    it('does not explain unrelated failures', () => {
      assert.strictEqual(
        BrowserManager.missingDisplayLaunchError(
          new Error(
            'Protocol error (Target.setDiscoverTargets): Target closed',
          ),
          false,
        ),
        undefined,
      );
    });
  });

  it('cannot launch multiple times with the same profile', async () => {
    await runWithRetry(async () => {
      const tmpDir = os.tmpdir();
      const folderPath = path.join(
        tmpDir,
        `temp-folder-${crypto.randomUUID()}`,
      );
      const manager1 = new BrowserManager(
        createMockServerConfig({
          headless: true,
          isolated: false,
          userDataDir: folderPath,
          executablePath: await getExecutablePath(),
        }),
      );
      const browser1 = await manager1.ensureBrowser();
      try {
        try {
          const manager2 = new BrowserManager(
            createMockServerConfig({
              headless: true,
              isolated: false,
              userDataDir: folderPath,
              executablePath: await getExecutablePath(),
            }),
          );
          const browser2 = await manager2.ensureBrowser();
          await safeClose(browser2);
          assert.fail('not reached');
        } catch (err) {
          assert.ok(err instanceof Error);
          assert.strictEqual(
            err.message,
            `The browser is already running for ${folderPath}. Use --isolated to run multiple browser instances.`,
          );
        }
      } finally {
        await safeClose(browser1);
      }
    });
  });

  it('launches with the initial viewport', async () => {
    await runWithRetry(async () => {
      const tmpDir = os.tmpdir();
      const folderPath = path.join(
        tmpDir,
        `temp-folder-${crypto.randomUUID()}`,
      );
      const manager = new BrowserManager(
        createMockServerConfig({
          headless: true,
          isolated: false,
          userDataDir: folderPath,
          executablePath: await getExecutablePath(),
          viewport: {
            width: 1501,
            height: 801,
          },
        }),
      );
      const browser = await manager.ensureBrowser();
      try {
        const [page] = await browser.pages();
        const result = await page.evaluate(() => {
          return {width: window.innerWidth, height: window.innerHeight};
        });
        assert.deepStrictEqual(result, {
          width: 1501,
          height: 801,
        });
      } finally {
        await safeClose(browser);
      }
    });
  });

  it('connects to an existing browser with userDataDir', async () => {
    await runWithRetry(async () => {
      const tmpDir = os.tmpdir();
      const folderPath = path.join(
        tmpDir,
        `temp-folder-${crypto.randomUUID()}`,
      );
      const launchManager = new BrowserManager(
        createMockServerConfig({
          headless: true,
          isolated: false,
          userDataDir: folderPath,
          executablePath: await getExecutablePath(),
          chromeArg: ['--remote-debugging-port=0'],
        }),
      );
      const browser = await launchManager.ensureBrowser();
      try {
        const manager = new BrowserManager(
          createMockServerConfig({
            userDataDir: folderPath,
            autoConnect: true,
          }),
          {authTokensFilePath: null},
        );
        const connectedBrowser = await manager.ensureBrowser();
        assert.ok(connectedBrowser);
        assert.ok(connectedBrowser.connected);
        await manager.close();
      } finally {
        await safeClose(browser);
      }
    });
  });

  describe('Blocking', () => {
    const server = serverHooks();

    it('blocks URLs in blocklist', async () => {
      await runWithRetry(async () => {
        server.addHtmlRoute(
          '/allowed.html',
          '<html><body>Allowed</body></html>',
        );
        server.addHtmlRoute(
          '/blocked.html',
          '<html><body>Blocked</body></html>',
        );

        const manager = new BrowserManager(
          createMockServerConfig({
            headless: true,
            isolated: true,
            executablePath: await getExecutablePath(),
            blockedUrlPattern: ['*://*:*/blocked.html'],
          }),
        );
        const browser = await manager.ensureBrowser();
        try {
          const page = await browser.newPage();

          // Access allowed URL
          await page.goto(server.getRoute('/allowed.html'));
          const content = await page.evaluate(() => document.body.textContent);
          assert.strictEqual(content, 'Allowed');

          // Fetch of blocked URL from the page
          const fetchSucceeded = await page.evaluate(async url => {
            try {
              await fetch(url, {signal: AbortSignal.timeout(5000)});
              return true;
            } catch {
              return false;
            }
          }, server.getRoute('/blocked.html'));

          assert.strictEqual(fetchSucceeded, false);
        } finally {
          await safeClose(browser);
        }
      });
    });

    it('blocks URLs not in allowlist', async () => {
      await runWithRetry(async () => {
        server.addHtmlRoute(
          '/allowed.html',
          '<html><body>Allowed</body></html>',
        );
        server.addHtmlRoute(
          '/blocked.html',
          '<html><body>Blocked</body></html>',
        );

        const manager = new BrowserManager(
          createMockServerConfig({
            headless: true,
            isolated: true,
            executablePath: await getExecutablePath(),
            allowedUrlPattern: ['*://*:*/allowed.html'],
          }),
        );
        const browser = await manager.ensureBrowser();
        try {
          const page = await browser.newPage();

          // Access allowed URL
          await page.goto(server.getRoute('/allowed.html'));
          const content = await page.evaluate(() => document.body.textContent);
          assert.strictEqual(content, 'Allowed');

          // Fetch of blocked URL from the page
          const fetchSucceeded = await page.evaluate(async url => {
            try {
              await fetch(url, {signal: AbortSignal.timeout(5000)});
              return true;
            } catch {
              return false;
            }
          }, server.getRoute('/blocked.html'));

          assert.strictEqual(fetchSucceeded, false);
        } finally {
          await safeClose(browser);
        }
      });
    });
  });

  describe('makeTargetFilter', () => {
    it('filters internal chrome and extension targets', () => {
      const filterWithoutExtensions = BrowserManager.makeTargetFilter(false);
      const filterWithExtensions = BrowserManager.makeTargetFilter(true);

      const mockTarget = (url: string) => ({
        url: () => url,
      });

      // Newtab and inspect allowances
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome://newtab/')),
        true,
      );
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome://inspect')),
        true,
      );
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome://inspect/#devices')),
        true,
      );

      // Disallowed internal schemes
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome://settings')),
        false,
      );
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome://version')),
        false,
      );
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('chrome-untrusted://terminal')),
        false,
      );

      // Extensions toggle
      assert.strictEqual(
        filterWithoutExtensions(
          mockTarget('chrome-extension://abcdef/popup.html'),
        ),
        false,
      );
      assert.strictEqual(
        filterWithExtensions(
          mockTarget('chrome-extension://abcdef/popup.html'),
        ),
        true,
      );

      // Web URLs
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('https://example.com')),
        true,
      );
      assert.strictEqual(
        filterWithoutExtensions(mockTarget('about:blank')),
        true,
      );
    });
  });

  describe('autoConnect auth tokens', () => {
    async function withAutoConnectManager(
      prefix: string,
      fn: (
        manager: BrowserManager,
        userDataDir: string,
        authTokensFilePath: string,
      ) => Promise<void>,
      port = 9222,
    ): Promise<void> {
      using dir = createTempDir(prefix);
      fs.writeFileSync(
        path.join(dir.path, 'DevToolsActivePort'),
        `${port}\n/devtools/browser/test`,
      );
      const authTokensFilePath = path.join(
        dir.path,
        'auth-tokens',
        'auth-tokens.json',
      );
      const manager = new BrowserManager(
        createMockServerConfig({autoConnect: true, userDataDir: dir.path}),
        {authTokensFilePath},
      );
      await fn(manager, dir.path, authTokensFilePath);
    }

    function sendWebSocketTextFrame(socket: Duplex, text: string): void {
      const payload = Buffer.from(text, 'utf8');
      const header =
        payload.length < 126
          ? Buffer.from([0x81, payload.length])
          : Buffer.from([
              0x81,
              126,
              (payload.length >> 8) & 0xff,
              payload.length & 0xff,
            ]);
      socket.write(Buffer.concat([header, payload]));
    }

    function attachMinimalCdpWebSocket(
      request: http.IncomingMessage,
      socket: Duplex,
      responseToken?: string,
    ): void {
      const key = request.headers['sec-websocket-key'];
      assert.ok(typeof key === 'string');
      const accept = crypto
        .createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      const tokenHeader = responseToken
        ? `${AUTH_TOKEN_HEADER}: ${responseToken}\r\n`
        : '';
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          tokenHeader +
          '\r\n',
      );

      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 2) {
          const opcode = buffer[0] & 0x0f;
          const masked = (buffer[1] & 0x80) !== 0;
          let payloadLength = buffer[1] & 0x7f;
          let offset = 2;
          if (payloadLength === 126) {
            if (buffer.length < 4) {
              return;
            }
            payloadLength = buffer.readUInt16BE(2);
            offset = 4;
          }
          const maskLength = masked ? 4 : 0;
          if (buffer.length < offset + maskLength + payloadLength) {
            return;
          }
          const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
          const payload = Buffer.from(
            buffer.subarray(
              offset + maskLength,
              offset + maskLength + payloadLength,
            ),
          );
          buffer = buffer.subarray(offset + maskLength + payloadLength);
          if (mask) {
            for (let i = 0; i < payload.length; i++) {
              payload[i] ^= mask[i % 4];
            }
          }
          if (opcode === 0x8) {
            socket.end();
            return;
          }
          if (opcode === 0x1) {
            const msg: unknown = JSON.parse(payload.toString('utf8'));
            if (
              typeof msg === 'object' &&
              msg !== null &&
              'id' in msg &&
              'method' in msg
            ) {
              const result =
                msg.method === 'Target.getBrowserContexts'
                  ? {browserContextIds: []}
                  : {};
              sendWebSocketTextFrame(
                socket,
                JSON.stringify({id: msg.id, result}),
              );
            }
          }
        }
      });
    }

    it('captures, reuses, rotates, and clears auth tokens over HTTP upgrade', async () => {
      await using endpoint = http.createServer();
      const sockets = new Set<Duplex>();
      const signal = AbortSignal.timeout(10_000);
      const receivedTokens: Array<string | string[] | undefined> = [];
      let upgrades = 0;

      endpoint.on('upgrade', (request, socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        receivedTokens.push(request.headers['x-devtools-auth-token']);
        upgrades++;
        if (upgrades === 1) {
          attachMinimalCdpWebSocket(request, socket, 'real-token-1');
          return;
        }
        if (upgrades === 2) {
          attachMinimalCdpWebSocket(request, socket);
          return;
        }
        if (upgrades === 3) {
          attachMinimalCdpWebSocket(request, socket, 'real-token-2');
          return;
        }
        if (upgrades === 4) {
          socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        attachMinimalCdpWebSocket(request, socket, 'real-token-3');
      });

      try {
        endpoint.listen(0, '127.0.0.1');
        await once(endpoint, 'listening', {signal});
        const address = endpoint.address();
        assert.ok(address && typeof address === 'object');
        await withAutoConnectManager(
          'auto-connect-real-upgrade-',
          async manager => {
            await raceWithSignal(manager.ensureBrowser(), signal);
            await manager.close();

            await raceWithSignal(manager.ensureBrowser(), signal);
            await manager.close();

            await raceWithSignal(manager.ensureBrowser(), signal);
            await manager.close();

            await assert.rejects(
              raceWithSignal(manager.ensureBrowser(), signal),
              /Could not connect/,
            );

            await raceWithSignal(manager.ensureBrowser(), signal);
            await manager.close();
          },
          address.port,
        );

        assert.deepStrictEqual(receivedTokens, [
          undefined,
          'real-token-1',
          'real-token-1',
          'real-token-2',
          undefined,
        ]);
      } finally {
        for (const socket of sockets) {
          socket.destroy();
        }
      }
    });

    it('handles Chrome without auth token support gracefully', async () => {
      const sentHeaders: Array<Record<string, string> | undefined> = [];
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          sentHeaders.push(options.wsOptions?.headers);
          options.wsOptions?.onResponseHeaders?.({});
          return createMockPuppeteerBrowser();
        });

      await withAutoConnectManager('auto-connect-no-token-', async manager => {
        await manager.ensureBrowser();
        await manager.close();
        await manager.ensureBrowser();
        await manager.close();
      });

      assert.deepStrictEqual(sentHeaders, [undefined, undefined]);
    });

    it('keeps cached token across non-403 connect errors', async () => {
      const sentTokens: Array<string | undefined> = [];
      let callCount = 0;
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          callCount++;
          sentTokens.push(options.wsOptions?.headers?.[AUTH_TOKEN_HEADER]);
          if (callCount === 1) {
            options.wsOptions?.onResponseHeaders?.({
              'x-devtools-auth-token': 'token-keep',
            });
            return createMockPuppeteerBrowser();
          }
          if (callCount === 2) {
            throw new Error('Opening handshake has timed out');
          }
          return createMockPuppeteerBrowser();
        });

      await withAutoConnectManager(
        'auto-connect-transient-error-',
        async manager => {
          await manager.ensureBrowser();
          await manager.close();
          await assert.rejects(manager.ensureBrowser(), /Could not connect/);
          await manager.ensureBrowser();
          await manager.close();
        },
      );

      assert.deepStrictEqual(sentTokens, [
        undefined,
        'token-keep',
        'token-keep',
      ]);
    });

    it('stores and clears tokens for channel-based autoConnect including wrapped 403 errors', async () => {
      using fakeHome = createTempDir('auto-connect-channel-home-');
      sinon.stub(os, 'homedir').returns(fakeHome.path);
      sinon.stub(fs, 'realpathSync').callsFake(p => path.resolve(String(p)));
      const sentTokens: Array<string | undefined> = [];
      let callCount = 0;
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          callCount++;
          sentTokens.push(options.wsOptions?.headers?.[AUTH_TOKEN_HEADER]);
          if (callCount === 1) {
            options.wsOptions?.onResponseHeaders?.({
              'x-devtools-auth-token': 'channel-token-1',
            });
            return createMockPuppeteerBrowser();
          }
          if (callCount === 2) {
            throw new Error(
              'Could not find DevToolsActivePort for chrome at /tmp/DevToolsActivePort',
              {cause: new Error('Unexpected server response: 403')},
            );
          }
          return createMockPuppeteerBrowser();
        });

      const manager = new BrowserManager(
        createMockServerConfig({
          autoConnect: true,
          channel: 'stable',
        }),
        {authTokensFilePath: null},
      );

      await manager.ensureBrowser();
      await manager.close();
      await assert.rejects(manager.ensureBrowser(), /Could not connect/);
      await manager.ensureBrowser();
      await manager.close();

      assert.deepStrictEqual(sentTokens, [
        undefined,
        'channel-token-1',
        undefined,
      ]);
    });

    it('redacts X-DevTools-Auth-Token in connection logs', async () => {
      const secretToken = 'AUTH_TOKEN_SECRET_987654';
      let callCount = 0;
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          callCount++;
          if (callCount === 1) {
            options.wsOptions?.onResponseHeaders?.({
              'x-devtools-auth-token': secretToken,
            });
          }
          return createMockPuppeteerBrowser();
        });

      await withAutoConnectManager(
        'auto-connect-token-log-',
        async (manager, dirPath) => {
          const logPath = path.join(dirPath, 'connect.log');
          const logFile = saveLogsToFile(logPath);
          try {
            await manager.ensureBrowser();
            await manager.close();
            await manager.ensureBrowser();
            await manager.close();
          } finally {
            await flushLogs(logFile);
          }

          const logContent = fs.readFileSync(logPath, 'utf8');
          assert.ok(logContent.includes(`"${AUTH_TOKEN_HEADER}":"[REDACTED]"`));
          assert.ok(!logContent.includes(secretToken));
        },
      );
    });

    it('does not attach onResponseHeaders for wsEndpoint or browserUrl connections', async () => {
      const seenCallbacks: unknown[] = [];
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          seenCallbacks.push(options.wsOptions?.onResponseHeaders);
          return createMockPuppeteerBrowser();
        });

      const wsManager = new BrowserManager(
        createMockServerConfig({
          wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        }),
      );
      await wsManager.ensureBrowser();
      await wsManager.close();

      const urlManager = new BrowserManager(
        createMockServerConfig({
          browserUrl: 'http://127.0.0.1:9222',
        }),
      );
      await urlManager.ensureBrowser();
      await urlManager.close();

      assert.deepStrictEqual(seenCallbacks, [undefined, undefined]);
    });

    it('reuses persisted auth token across BrowserManager restarts and clears it on 403', async () => {
      const sentTokens: Array<string | undefined> = [];
      let callCount = 0;
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          callCount++;
          sentTokens.push(options.wsOptions?.headers?.[AUTH_TOKEN_HEADER]);
          if (callCount === 1) {
            options.wsOptions?.onResponseHeaders?.({
              'x-devtools-auth-token': 'persisted-token',
            });
            return createMockPuppeteerBrowser();
          }
          if (callCount === 2) {
            throw new Error('Unexpected server response: 403');
          }
          return createMockPuppeteerBrowser();
        });

      await withAutoConnectManager(
        'auto-connect-restart-',
        async (firstManager, userDataDir, authTokensFilePath) => {
          await firstManager.ensureBrowser();
          await firstManager.close();

          const secondManager = new BrowserManager(
            createMockServerConfig({autoConnect: true, userDataDir}),
            {authTokensFilePath},
          );
          await assert.rejects(
            secondManager.ensureBrowser(),
            /Could not connect/,
          );

          const thirdManager = new BrowserManager(
            createMockServerConfig({autoConnect: true, userDataDir}),
            {authTokensFilePath},
          );
          await thirdManager.ensureBrowser();
          await thirdManager.close();
        },
      );

      assert.deepStrictEqual(sentTokens, [
        undefined,
        'persisted-token',
        undefined,
      ]);
    });

    it('does not delete a concurrently persisted token on tokenless 403', async () => {
      const sentTokens: Array<string | undefined> = [];
      let callCount = 0;
      let concurrentConnect: (() => Promise<void>) | undefined;
      sinon
        .stub(puppeteer, 'connect')
        .callsFake(async (options: ConnectOptions) => {
          callCount++;
          sentTokens.push(options.wsOptions?.headers?.[AUTH_TOKEN_HEADER]);
          if (callCount === 1) {
            await concurrentConnect?.();
            throw new Error('Unexpected server response: 403');
          }
          if (callCount === 2) {
            options.wsOptions?.onResponseHeaders?.({
              'x-devtools-auth-token': 'concurrent-token',
            });
            return createMockPuppeteerBrowser();
          }
          return createMockPuppeteerBrowser();
        });

      await withAutoConnectManager(
        'auto-connect-concurrent-403-',
        async (firstManager, userDataDir, authTokensFilePath) => {
          concurrentConnect = async () => {
            const otherManager = new BrowserManager(
              createMockServerConfig({autoConnect: true, userDataDir}),
              {authTokensFilePath},
            );
            await otherManager.ensureBrowser();
            await otherManager.close();
          };

          await assert.rejects(
            firstManager.ensureBrowser(),
            /Could not connect/,
          );

          const thirdManager = new BrowserManager(
            createMockServerConfig({autoConnect: true, userDataDir}),
            {authTokensFilePath},
          );
          await thirdManager.ensureBrowser();
          await thirdManager.close();
        },
      );

      assert.deepStrictEqual(sentTokens, [
        undefined,
        undefined,
        'concurrent-token',
      ]);
    });
  });
});
