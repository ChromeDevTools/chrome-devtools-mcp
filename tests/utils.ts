// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import './setupDevTools.js';

import assert from 'node:assert';
import {spawn, type ChildProcess} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, type TestContext} from 'node:test';
import sinon from 'sinon';

import type {ParsedArguments} from '../src/config/mcp-options.js';
import {stopDaemon} from '../src/daemon/client.js';
import {isDaemonRunning} from '../src/daemon/utils.js';
import {McpContext, type McpContextOptions} from '../src/McpContext.js';
import {McpResponse} from '../src/McpResponse.js';
import {HeapSnapshotManager} from '../src/processors/HeapSnapshotManager.js';
import {TextSnapshot} from '../src/TextSnapshot.js';
import {
  BrowserEnum,
  computeExecutablePath,
  DevTools,
  Locator,
  puppeteer,
  PUPPETEER_REVISIONS,
  type Browser,
  type Frame,
  type HTTPRequest,
  type HTTPResponse,
  type LaunchOptions,
  type Page,
  type Protocol,
  type Target,
} from '../src/third_party/browser.js';
import type {CallToolResult} from '../src/third_party/index.js';
import {getTempFilePath} from '../src/utils/files.js';
import {stableIdSymbol} from '../src/utils/id.js';
import {TaskRunner} from '../src/utils/TaskRunner.js';

import {
  createMockParsedArguments,
  createMockPuppeteerBrowser,
  createMockPuppeteerPage,
  createMockServerConfig,
  stripUndefined,
} from './mocks.js';

export function assertNoServiceWorkerReported(
  targets: Target[],
  id: string,
): void {
  const target = targets.find(target => {
    return target.url().includes(id) && target.type() === 'service_worker';
  });
  assert.strictEqual(target, undefined);
}

export function getTextContent(
  content: CallToolResult['content'][number],
): string {
  if (content.type === 'text') {
    return content.text;
  }
  throw new Error(`Expected text content but got ${content.type}`);
}

export function getImageContent(content: CallToolResult['content'][number]): {
  data: string;
  mimeType: string;
} {
  if (content.type === 'image') {
    return {data: content.data, mimeType: content.mimeType};
  }
  throw new Error(`Expected image content but got ${content.type}`);
}

export function extractExtensionId(response: McpResponse): string {
  const responseLine = response.responseLines[0];
  assert.ok(responseLine, 'Response should not be empty');
  const match = responseLine.match(/Extension installed\. Id: (.+)/);
  const extensionId = match ? match[1] : null;
  assert.ok(extensionId, 'Response should contain a valid key');
  return extensionId;
}

export async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

const browsers = new Map<string, Browser>();
let context: McpContext | undefined;

async function closeBrowserSafely(browser: Browser): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      browser.close(),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('browser.close timeout')),
          2000,
        );
      }),
    ]);
  } catch {
    browser.process()?.kill('SIGKILL');
  } finally {
    clearTimeout(timeoutId);
  }
}

async function closeAllBrowsers(): Promise<void> {
  if (browsers.size === 0) {
    return;
  }
  const openBrowsers = Array.from(browsers.values());
  browsers.clear();
  await Promise.all(openBrowsers.map(browser => closeBrowserSafely(browser)));
}

after(async () => {
  await closeAllBrowsers();
});

export async function withBrowser(
  cb: (browser: Browser, page: Page) => Promise<void>,
  options: {
    debug?: boolean;
    autoOpenDevTools?: boolean;
    executablePath?: string;
    args?: string[];
    blockedUrlPattern?: string[];
    allowedUrlPattern?: string[];
  } = {},
): Promise<void> {
  let attempt = 1;
  while (attempt <= 3) {
    const launchOptions: LaunchOptions = {
      executablePath: options.executablePath ?? (await getExecutablePath()),
      headless: !options.debug,
      defaultViewport: null,
      devtools: options.autoOpenDevTools ?? false,
      pipe: true,
      handleDevToolsAsPage: true,
      args: [...(options.args || []), '--screen-info={3840x2160}'],
      enableExtensions: true,
      blocklist: options.blockedUrlPattern,
      allowlist: options.allowedUrlPattern,
    };
    const key = JSON.stringify(launchOptions);

    let browser = browsers.get(key);
    if (!browser) {
      browser = await puppeteer.launch(launchOptions);
      browsers.set(key, browser);
    }

    let runTimeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const newPage = await browser.newPage();
          // Close other pages.
          await Promise.all(
            (await browser.pages()).map(async page => {
              if (page !== newPage) {
                await page.close();
              }
            }),
          );

          await cb(browser, newPage);
        })(),
        new Promise<never>((_, reject) => {
          runTimeoutId = setTimeout(
            () => reject(new Error('withBrowser timeout exceeded')),
            60000,
          );
        }),
      ]);
      return;
    } catch (error) {
      browsers.delete(key);
      await closeBrowserSafely(browser);

      const isRetryable =
        error instanceof Error &&
        (error.message === 'withBrowser timeout exceeded' ||
          error.message.includes('Navigation timeout') ||
          error.message.includes("Couldn't fetch install info") ||
          error.message.includes('closed') ||
          error.message.includes('crash') ||
          error.message.includes('hang'));

      if (attempt === 3 || !isRetryable) {
        throw error;
      }
      attempt++;
      await new Promise(r => setTimeout(r, 1000));
    } finally {
      clearTimeout(runTimeoutId);
    }
  }
}

/**
 * Creates an McpContext that is already connected to `browser`.
 */
export async function createConnectedMcpContext(
  browser: Browser,
  options: Omit<McpContextOptions, 'getBrowser' | 'taskRunner'> & {
    taskRunner?: TaskRunner;
  },
  locatorClass?: typeof Locator,
): Promise<McpContext> {
  const context = McpContext.create(
    undefined,
    {
      taskRunner: new TaskRunner(),
      ...options,
      getBrowser: async () => browser,
    },
    locatorClass,
  );
  await context.ensureBrowser();
  return context;
}

export async function withMcpContext(
  cb: (
    response: McpResponse,
    context: McpContext,
    args: ParsedArguments,
  ) => Promise<void>,
  options: {
    debug?: boolean;
    autoOpenDevTools?: boolean;
    performanceCrux?: boolean;
    sourceMaps?: boolean;
    executablePath?: string;
    args?: string[];
    blockedUrlPattern?: string[];
    allowedUrlPattern?: string[];
    allowUnrestrictedPaths?: boolean;
    navigationTimeout?: number;
  } = {},
  args: Partial<ParsedArguments> = {},
): Promise<void> {
  await withBrowser(async browser => {
    TextSnapshot.resetCounter();
    McpContext.resetPageIdsForTesting();
    McpContext.resetWorkerIdsForTesting();
    const parsedArgs = createMockParsedArguments(args);
    const serverConfig = createMockServerConfig({
      ...args,
      ...stripUndefined({
        performanceCrux: options.performanceCrux,
        sourceMaps: options.sourceMaps,
        allowedUrlPattern: options.allowedUrlPattern,
        blockedUrlPattern: options.blockedUrlPattern,
        allowUnrestrictedPaths: options.allowUnrestrictedPaths,
      }),
    });
    const response = new McpResponse(serverConfig);
    const heapSnapshotManager = new HeapSnapshotManager(new TaskRunner());
    if (context) {
      context.dispose();
    }
    context = await createConnectedMcpContext(
      browser,
      {
        config: serverConfig,
        navigationTimeout:
          options.navigationTimeout ??
          (process.platform === 'win32' ? 20000 : undefined),
        heapSnapshotManager,
      },
      Locator,
    );

    response.setPage(context.getSelectedMcpPage());

    try {
      await cb(response, context, parsedArgs);
    } finally {
      context.dispose();
      heapSnapshotManager.dispose();
      context = undefined;
    }
  }, options);
}

export function getMockRequest(
  options: {
    url?: string;
    method?: string;
    response?: HTTPResponse;
    failure?: HTTPRequest['failure'];
    resourceType?: string;
    hasPostData?: boolean;
    postData?: string;
    fetchPostData?: Promise<string>;
    stableId?: number;
    navigationRequest?: boolean;
    frame?: Frame;
    redirectChain?: HTTPRequest[];
    headers?: Record<string, string>;
    initiator?: Protocol.Network.Initiator;
  } = {},
): HTTPRequest {
  return {
    url() {
      return options.url ?? 'http://example.com';
    },
    method() {
      return options.method ?? 'GET';
    },
    fetchPostData() {
      return options.fetchPostData ?? Promise.reject();
    },
    hasPostData() {
      return options.hasPostData ?? false;
    },
    postData() {
      return options.postData;
    },
    response() {
      return options.response ?? null;
    },
    failure() {
      return options.failure?.() ?? null;
    },
    resourceType() {
      return options.resourceType ?? 'document';
    },
    headers(): Record<string, string> {
      return (
        options.headers ?? {
          'content-size': '10',
        }
      );
    },
    redirectChain(): HTTPRequest[] {
      // Puppeteer returns a fresh copy on every call (HTTPRequest returns
      // `this._redirectChain.slice()`); mirror that so formatters can't share
      // and accidentally mutate the same array across calls.
      return [...(options.redirectChain ?? [])];
    },
    isNavigationRequest() {
      return options.navigationRequest ?? false;
    },
    frame() {
      return options.frame ?? ({} as Frame);
    },
    initiator() {
      return options.initiator;
    },
    [stableIdSymbol]: options.stableId ?? 1,
  } as unknown as HTTPRequest;
}

export function getMockResponse(
  options: {
    status?: number;
    headers?: Record<string, string>;
  } = {},
): HTTPResponse {
  return {
    status() {
      return options.status ?? 200;
    },
    headers(): Record<string, string> {
      return options.headers ?? {};
    },
  } as unknown as HTTPResponse;
}

export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): string {
  const bodyContent = strings.reduce((acc, str, i) => {
    return acc + str + (values[i] || '');
  }, '');

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>My test page</title>
  </head>
  <body>
    ${bodyContent}
  </body>
</html>`;
}

export function stabilizeStructuredContent(content: unknown): string {
  if (typeof content === 'string') {
    return stabilizeResponseOutput(content);
  }
  const stabilize = (c: unknown): unknown => {
    if (typeof c === 'string') {
      return stabilizeResponseOutput(c);
    }
    if (Array.isArray(c)) {
      return c.map(item => stabilize(item));
    }
    if (typeof c === 'object' && c !== null) {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(c)) {
        if (key === 'snapshotFilePath' && typeof value === 'string') {
          result[key] = '<file>';
        } else {
          result[key] = stabilize(value);
        }
      }
      return result;
    }
    return c;
  };

  return JSON.stringify(stabilize(content), null, 2);
}

export function stabilizeResponseOutput(text: unknown): string {
  if (typeof text !== 'string') {
    throw new Error('Input must be string');
  }
  let output = text;
  const dateRegEx = /.{3}, \d{2} .{3} \d{4} \d{2}:\d{2}:\d{2} [A-Z]{3}/g;
  output = output.replaceAll(dateRegEx, '<long date>');

  const localhostRegEx = /localhost:\d{5}/g;
  output = output.replaceAll(localhostRegEx, 'localhost:<port>');

  const loopbackAddress = /127.0.0.1:\d{5}/g;
  output = output.replaceAll(loopbackAddress, '127.0.0.1:<port>');

  const userAgentRegEx = /user-agent:.*\n/g;
  output = output.replaceAll(userAgentRegEx, 'user-agent:<user-agent>\n');

  const chUaRegEx = /sec-ch-ua:"Chromium";v="\d{3}"/g;
  output = output.replaceAll(chUaRegEx, 'sec-ch-ua:"Chromium";v="<version>"');

  // sec-ch-ua-platform:"Linux"
  const chUaPlatformRegEx = /sec-ch-ua-platform:"[a-zA-Z]*"/g;
  output = output.replaceAll(chUaPlatformRegEx, 'sec-ch-ua-platform:"<os>"');

  const savedSnapshot = /Saved snapshot to (.*)/g;
  output = output.replaceAll(savedSnapshot, 'Saved snapshot to <file>');

  const acceptLanguageRegEx = /accept-language:.*\n/g;
  output = output.replaceAll(acceptLanguageRegEx, 'accept-language:<lang>\n');

  // Stabilize URL-encoded file paths
  const fileUriRegEx = /file%3A%2F%2F%2F[^)\n]+/g;
  output = output.replaceAll(fileUriRegEx, '<file-path>');

  return output;
}

export function getMockAggregatedIssue(): sinon.SinonStubbedInstance<DevTools.AggregatedIssue> {
  const mockAggregatedIssue = sinon.createStubInstance(
    DevTools.AggregatedIssue,
  );
  mockAggregatedIssue.getAllIssues.returns([]);
  return mockAggregatedIssue;
}

export function getMockBrowser(options?: {
  process?: ChildProcess | null;
  wsEndpoint?: string;
}): Browser {
  const page = createMockPuppeteerPage();
  const browser = createMockPuppeteerBrowser();
  browser.process.returns(options?.process ?? null);
  browser.wsEndpoint.returns(options?.wsEndpoint ?? '');
  browser.pages.resolves([page]);
  return browser;
}

export async function getExecutablePath(): Promise<string> {
  return (
    process.env['PUPPETEER_EXECUTABLE_PATH'] ||
    computeExecutablePath({
      cacheDir:
        process.env['PUPPETEER_CACHE_DIR'] ||
        path.join(os.homedir(), '.cache', 'puppeteer'),
      browser: BrowserEnum.CHROME,
      buildId: PUPPETEER_REVISIONS.chrome,
    })
  );
}

export const CLI_PATH: string = path.resolve(
  import.meta.dirname,
  '../src/bin/chrome-devtools.js',
);

export async function runCli(
  args: string[],
  sessionId?: string,
  options?: {cwd?: string},
): Promise<{status: number | null; stdout: string; stderr: string}> {
  return await new Promise((resolve, reject) => {
    const finalArgs = [...args];
    if (sessionId) {
      // Prepend so that the flag is not swallowed by a trailing `--`.
      finalArgs.unshift('--sessionId', sessionId);
    }
    const child = spawn(process.execPath, [CLI_PATH, ...finalArgs], {
      env: process.env,
      cwd: options?.cwd,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      process.stderr.write(chunk);
    });
    child.on('close', status => resolve({status, stdout, stderr}));
    child.on('error', reject);
  });
}

/**
 * Runs `chrome-devtools start` for tests that use the browser. Passes
 * `PUPPETEER_EXECUTABLE_PATH` as `--executablePath` when it is set.
 */
export async function startCli(
  sessionId: string,
  args: string[] = [],
  options?: {cwd?: string},
): Promise<{status: number | null; stdout: string; stderr: string}> {
  const chromePath = process.env['PUPPETEER_EXECUTABLE_PATH'];
  const pathArgs = chromePath ? [`--executablePath=${chromePath}`] : [];
  return await runCli(['start', ...args, ...pathArgs], sessionId, options);
}

export async function assertDaemonIsNotRunning(
  sessionId?: string,
): Promise<void> {
  const result = await runCli(['status'], sessionId);
  assert.strictEqual(
    result.stdout,
    'chrome-devtools-mcp daemon is not running.\n',
  );
}

/**
 * Stops the daemon in-process. Use it for test cleanup: it does not spawn
 * a CLI process, which takes about a second per call.
 */
export async function stopDaemonForCleanup(sessionId: string): Promise<void> {
  await stopDaemon(sessionId);
  assert.ok(!isDaemonRunning(sessionId), 'daemon is still running');
}

/**
 * Creates a new CLI session ID for one test and stops its daemon after the
 * test. Each test gets its own session, so tests can run concurrently.
 */
export function createCliSession(t: TestContext): string {
  const sessionId = crypto.randomUUID();
  t.after(async () => {
    await stopDaemonForCleanup(sessionId);
  });
  return sessionId;
}

export async function assertDaemonIsRunning(sessionId?: string): Promise<void> {
  const result = await runCli(['status'], sessionId);
  assert.ok(
    result.stdout.startsWith('chrome-devtools-mcp daemon is running.\n'),
    'chrome-devtools-mcp daemon is not running',
  );
}

export async function waitExecutionFor(
  func: () => Promise<void>,
  timeout: number,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 10000) {
    try {
      await func();
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100)); // wait and retry
    }
  }

  throw new Error(`Timeout of ${timeout} reached.`);
}

export function createTempDir(
  prefix = 'chrome-devtools-test-',
  baseDir: string = os.tmpdir(),
): {
  path: string;
  [Symbol.dispose]: () => void;
} {
  const dirPath = fs.mkdtempSync(path.join(baseDir, prefix));
  return {
    path: dirPath,
    [Symbol.dispose](): void {
      try {
        fs.rmSync(dirPath, {recursive: true, force: true});
      } catch {
        // ignore
      }
    },
  };
}

export function createTempFile(
  content: string,
  fileName: string,
  baseDir: string = os.tmpdir(),
): {
  path: string;
  [Symbol.dispose]: () => void;
} {
  const dirPath = fs.mkdtempSync(
    path.join(baseDir, 'chrome-devtools-test-file-'),
  );
  const filePath = path.join(dirPath, fileName);
  fs.writeFileSync(filePath, content);
  return {
    path: filePath,
    [Symbol.dispose](): void {
      try {
        fs.rmSync(dirPath, {recursive: true, force: true});
      } catch {
        // ignore
      }
    },
  };
}

export async function createDisposableTempFile(filename: string): Promise<{
  path: string;
  [Symbol.dispose]: () => void;
}> {
  const filepath = await getTempFilePath(filename);
  return {
    path: filepath,
    [Symbol.dispose](): void {
      fs.rmSync(path.dirname(filepath), {recursive: true, force: true});
    },
  };
}

/**
 * Spawns a long-lived Node.js child process and waits until it executes JS so
 * its OS process command line (e.g. `/proc/<pid>/cmdline`) is populated.
 */
export async function spawnReadyProcess(extraArgs: string[] = []): Promise<{
  pid: number;
  child: ChildProcess;
  [Symbol.dispose]: () => void;
}> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "process.stdout.write('1'); setInterval(() => {}, 1000)",
      '--',
      ...extraArgs,
    ],
    {
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      function cleanup(): void {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.off('error', onError);
        child.off('exit', onExit);
      }
      function onData(): void {
        cleanup();
        resolve();
      }
      function onError(error: Error): void {
        cleanup();
        reject(error);
      }
      function onExit(
        code: number | null,
        signal: NodeJS.Signals | null,
      ): void {
        cleanup();
        reject(
          new Error(
            `Child exited before ready (code=${code}, signal=${signal})`,
          ),
        );
      }
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for child process to start'));
      }, 10_000);
      child.stdout.on('data', onData);
      child.on('error', onError);
      child.on('exit', onExit);
    });
    const pid = child.pid;
    assert.ok(pid, 'Child process should have a PID');
    child.stdout.destroy();
    return {
      pid,
      child,
      [Symbol.dispose](): void {
        child.kill();
        child.unref();
      },
    };
  } catch (error) {
    child.stdout.destroy();
    child.kill();
    child.unref();
    throw error;
  }
}
