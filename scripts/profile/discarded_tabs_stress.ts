/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Stress test for connecting chrome-devtools-mcp to a browser with many
 * discarded tabs across distinct origins (default: 100 tabs opened, 99
 * discarded).
 *
 * Each tab uses a distinct `tab-<i>.localhost` origin so Chrome Site Isolation
 * allocates separate renderer processes, serves `Cache-Control: no-store`, and
 * runs realistic DOM/JS work on load. After loading the 1 active tab,
 * Puppeteer disconnects and the test extension opens and immediately discards
 * each background tab in small batches so setup stays fast even at 500+ tabs.
 *
 * Usage:
 *   npm run build
 *   node scripts/profile/discarded_tabs_stress.ts \
 *     [--tabs=100] [--concurrency=5] [--payload-kb=256] [--script-work-ms=50] \
 *     [--executable-path=/path/to/chrome] [--headless=true]
 */

import type {ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {text} from 'node:stream/consumers';
import {parseArgs} from 'node:util';

import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import puppeteer from 'puppeteer';

import {terminateProcess} from '../../tests/processUtils.ts';

import {isObject, parseNonNegativeInteger, withTimeout} from './utils.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');
const EXTENSION_PATH = path.join(
  ROOT_DIR,
  'tests/tools/fixtures/extension-tab-discard',
);
const MCP_SERVER_PATH = path.join(
  ROOT_DIR,
  'out/Default/gen/src/bin/chrome-devtools-mcp.js',
);

interface StressOptions {
  tabs: number;
  concurrency: number;
  payloadKb: number;
  scriptWorkMs: number;
  executablePath: string;
  headless: boolean;
}

function parseCliArgs(): StressOptions {
  const {values} = parseArgs({
    options: {
      tabs: {type: 'string', default: '100'},
      concurrency: {type: 'string', default: '5'},
      'payload-kb': {type: 'string', default: '256'},
      'script-work-ms': {type: 'string', default: '50'},
      'executable-path': {type: 'string'},
      headless: {type: 'string', default: 'true'},
    },
    strict: true,
  });

  const tabs = parseNonNegativeInteger(values.tabs, '--tabs');
  if (tabs < 2) {
    throw new Error(`--tabs must be at least 2 (received ${tabs}).`);
  }

  return {
    tabs,
    concurrency: Math.max(
      1,
      parseNonNegativeInteger(values.concurrency, '--concurrency'),
    ),
    payloadKb: parseNonNegativeInteger(values['payload-kb'], '--payload-kb'),
    scriptWorkMs: parseNonNegativeInteger(
      values['script-work-ms'],
      '--script-work-ms',
    ),
    executablePath:
      values['executable-path'] ??
      (process.env['PUPPETEER_EXECUTABLE_PATH'] || puppeteer.executablePath()),
    headless: values.headless !== 'false',
  };
}

function buildHeavyPageHtml(
  label: string,
  payloadKb: number,
  scriptWorkMs: number,
): string {
  const chunk =
    '<section class="card"><h2>Item</h2>' +
    '<p>Realistic page content for layout and DOM parsing.</p></section>\n';
  const repeatCount = Math.max(
    1,
    Math.floor((payloadKb * 1024) / chunk.length),
  );
  const bodyContent = chunk.repeat(repeatCount);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Tab ${label}</title>
    <style>
      .card {
        display: grid;
        padding: 8px;
        border: 1px solid #ccc;
        margin: 4px;
      }
    </style>
  </head>
  <body>
    <h1>Tab ${label}</h1>
    <div id="root">${bodyContent}</div>
    <script>
      const workEnd = performance.now() + ${scriptWorkMs};
      const retained = new Array(200_000).fill(${JSON.stringify(label)});
      while (performance.now() < workEnd) {
        Math.sqrt(Math.random());
      }
      globalThis.__stressRetained = retained;
    </script>
  </body>
</html>`;
}

async function main(): Promise<void> {
  const options = parseCliArgs();
  const expectedDiscarded = options.tabs - 1;
  const requestsAfterConnect: string[] = [];
  const discardDone = Promise.withResolvers<number>();
  void discardDone.promise.catch(() => undefined);
  let trackRequests = false;

  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? '';
    if (reqUrl === '/discard-done') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      void (async () => {
        try {
          const body = await text(req);
          res.writeHead(200, {'Content-Type': 'text/plain'});
          res.end('ok');
          const parsed: unknown = JSON.parse(body);
          if (isObject(parsed)) {
            if (typeof parsed.error === 'string') {
              discardDone.reject(new Error(parsed.error));
              return;
            }
            if (
              typeof parsed.progress === 'number' &&
              typeof parsed.total === 'number'
            ) {
              console.warn(
                `Opened and discarded ${parsed.progress}/${parsed.total}` +
                  ' background tabs...',
              );
              return;
            }
            if (typeof parsed.count === 'number') {
              discardDone.resolve(parsed.count);
              return;
            }
          }
          discardDone.reject(new Error(`Unexpected discard payload: ${body}`));
        } catch (err) {
          if (!res.writableEnded) {
            res.writeHead(400, {'Content-Type': 'text/plain'});
            res.end('error');
          }
          discardDone.reject(
            err instanceof Error ? err : new Error(String(err)),
          );
        }
      })();
      return;
    }

    if (trackRequests && !reqUrl.includes('favicon.ico')) {
      requestsAfterConnect.push(`${req.headers.host ?? ''}${reqUrl}`);
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      buildHeavyPageHtml(
        `${req.headers.host ?? ''}${reqUrl}`,
        options.payloadKb,
        options.scriptWorkMs,
      ),
    );
  });

  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'chrome-devtools-discarded-stress-'),
  );
  let chromeProcess: ChildProcess | null = null;
  let client: Client | undefined;
  let transport: StdioClientTransport | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind local test HTTP server.');
    }
    const port = address.port;
    const doneUrl = `http://127.0.0.1:${port}/discard-done`;

    console.warn(
      `Launching Chrome (${options.executablePath}) for ${options.tabs} tabs` +
        ` (${options.payloadKb} KB HTML,` +
        ` ${options.scriptWorkMs} ms JS each)...`,
    );
    const setupBrowser = await puppeteer.launch({
      executablePath: options.executablePath,
      userDataDir,
      headless: options.headless,
      enableExtensions: true,
      pipe: false,
      args: ['--screen-info={3840x2160}'],
    });
    const wsEndpoint = setupBrowser.wsEndpoint();
    chromeProcess = setupBrowser.process();

    const extension = await setupBrowser.installExtension(EXTENSION_PATH);
    const swTarget = await setupBrowser.waitForTarget(
      target =>
        target.type() === 'service_worker' &&
        target.url().includes(extension.id),
      {timeout: 15_000},
    );
    const worker = await swTarget.worker();
    if (!worker) {
      throw new Error('Extension service worker is not available.');
    }

    const activeTabUrl = `http://tab-0.localhost:${port}/`;
    const [initialPage] = await setupBrowser.pages();
    const activePage = initialPage ?? (await setupBrowser.newPage());
    await activePage.goto(activeTabUrl, {
      waitUntil: 'domcontentloaded',
    });

    console.warn(
      'Disconnecting setup client and opening + discarding' +
        ` ${expectedDiscarded} background tabs` +
        ` (concurrency=${options.concurrency})...`,
    );
    const setupStart = performance.now();
    await worker.evaluate(
      (
        urlTemplate: string,
        count: number,
        callbackUrl: string,
        maxConc: number,
      ) => {
        const fn: unknown = Object.getOwnPropertyDescriptor(
          globalThis,
          'scheduleOpenAndDiscardTabs',
        )?.value;
        if (typeof fn !== 'function') {
          throw new Error('scheduleOpenAndDiscardTabs is not defined');
        }
        fn(urlTemplate, count, callbackUrl, {concurrency: maxConc});
      },
      `http://tab-{i}.localhost:${port}/`,
      expectedDiscarded,
      doneUrl,
      options.concurrency,
    );
    await setupBrowser.disconnect();

    const setupTimeoutMs = Math.max(60_000, expectedDiscarded * 2_000);
    const discardedCount = await withTimeout(discardDone.promise, {
      timeout: setupTimeoutMs,
      message: 'Timed out opening and discarding tabs',
    });

    if (discardedCount !== expectedDiscarded) {
      throw new Error(
        `Expected ${expectedDiscarded} discarded tabs, got ${discardedCount}.`,
      );
    }
    const setupMs = Math.round(performance.now() - setupStart);
    console.warn(
      `Opened and discarded ${discardedCount} tabs in ${setupMs} ms.`,
    );

    // Start counting HTTP requests right before MCP connects.
    trackRequests = true;

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    env['CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS'] = 'true';
    env['CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS'] = 'true';

    const connectStart = performance.now();
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_SERVER_PATH, `--wsEndpoint=${wsEndpoint}`],
      env,
    });
    client = new Client({
      name: 'discarded-tabs-stress',
      version: '1.0.0',
    });
    await client.connect(transport);
    const listResult = await client.callTool({
      name: 'list_pages',
      arguments: {},
    });
    const connectAndListMs = Math.round(performance.now() - connectStart);

    const listOutputLines: string[] = [];
    if (Array.isArray(listResult.content)) {
      for (const item of listResult.content) {
        if (item.type === 'text') {
          listOutputLines.push(item.text);
        }
      }
    }
    const listOutput = listOutputLines.join('\n');

    console.warn('\n=== Discarded Tabs Stress Result ===');
    console.warn(`Tabs opened:          ${options.tabs}`);
    console.warn(`Tabs discarded:       ${discardedCount}`);
    console.warn(`MCP connect + list:   ${connectAndListMs} ms`);
    console.warn(`Reload HTTP requests: ${requestsAfterConnect.length}`);
    console.warn('list_pages output:');
    console.warn(listOutput);

    if (listResult.isError === true) {
      throw new Error(`FAIL: list_pages returned an error:\n${listOutput}`);
    }
    if (!listOutput.includes(activeTabUrl)) {
      throw new Error(
        `FAIL: list_pages output did not include active tab ${activeTabUrl}.`,
      );
    }
    if (requestsAfterConnect.length > 0) {
      throw new Error(
        `FAIL: ${requestsAfterConnect.length} discarded tab(s) reloaded on` +
          ' MCP connect.',
      );
    }
  } finally {
    await client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
    await terminateProcess(chromeProcess);
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    fs.rmSync(userDataDir, {recursive: true, force: true});
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
