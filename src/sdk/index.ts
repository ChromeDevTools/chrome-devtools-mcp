/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {BrowserManager} from '../BrowserManager.js';
import type {ParsedArguments} from '../config/mcp-options.js';
import {ServerConfig} from '../config/ServerConfig.js';
import {McpServer} from '../index.js';
import {isPageScopedTool} from '../tools/ToolDefinition.js';
import {createTools} from '../tools/tools.js';

import {
  createToolMethods,
  type DevToolsSdkTools,
  type SnapshotNode,
  type TakeSnapshotToolResult,
  type ToolResultBase,
} from './generated-types.js';

export * from './generated-types.js';

export type SnapshotMatcher =
  | string
  | RegExp
  | {
      role?: string | RegExp;
      name?: string | RegExp;
    }
  | ((node: SnapshotNode) => boolean);

export interface AttachDevToolsOptions {
  /** HTTP debugging endpoint of an already-running Chrome instance (e.g. `http://127.0.0.1:9222`). */
  browserUrl?: string;
  /** WebSocket endpoint of an already-running Chrome instance. */
  wsEndpoint?: string;
  /** Custom HTTP headers for WebSocket connections. */
  wsHeaders?: Record<string, string>;
  /** Automatically connect to a running Chrome 144+ instance with remote debugging enabled. */
  autoConnect?: boolean;
  /** Chrome release channel to launch when not attaching to an existing browser. */
  channel?: 'stable' | 'canary' | 'beta' | 'dev';
  /** Path to a Chrome executable to launch. */
  executablePath?: string;
  /** Launch Chrome in headless mode. */
  headless?: boolean;
  /** Use a temporary user-data-dir that is cleaned up on close. */
  isolated?: boolean;
  /** Path to a custom Chrome user-data-dir. */
  userDataDir?: string;
  /** Additional command-line flags passed to Chrome on launch. */
  chromeArg?: string[];
  /** Default Puppeteer Chrome arguments to omit on launch. */
  ignoreDefaultChromeArg?: string[];
  /** Ignore HTTPS certificate errors. */
  acceptInsecureCerts?: boolean;
  /** Proxy server configuration passed to Chrome. */
  proxyServer?: string;
  /** Initial viewport size when launching a browser. */
  viewport?: {width: number; height: number};
  /**
   * Automatically select the active page when attaching via `browserUrl`,
   * `wsEndpoint`, or `autoConnect` so network and console collectors are armed
   * before subsequent navigations. Defaults to `true`.
   */
  autoSelectPage?: boolean;
  /**
   * Enable page-ID routing on page-scoped tools. Defaults to `true`.
   * When omitted on a tool call, the SDK automatically targets the active page.
   */
  pageIdRouting?: boolean;
  /** Allowed filesystem roots for tools that read or write local files. */
  filesystemRoot?: string[];
  /** Allow file tools to access paths outside `filesystemRoot`. Defaults to `true` when `filesystemRoot` is unset. */
  allowUnrestrictedPaths?: boolean;
  /** Enable usage statistics collection. Defaults to `false` in the SDK. */
  usageStatistics?: boolean;
  /** Redact sensitive network headers from tool outputs. */
  redactNetworkHeaders?: boolean;
  /** Enable source maps in DevTools. */
  sourceMaps?: boolean;
  /** Number of navigations retained per page for network and console history. */
  maxNavigationSaved?: number;
  /** Include CrUX field data in performance traces. */
  performanceCrux?: boolean;
  /** Enable emulation tools. */
  categoryEmulation?: boolean;
  /** Enable performance tools. */
  categoryPerformance?: boolean;
  /** Enable network tools. */
  categoryNetwork?: boolean;
  /** Enable extension tools. */
  categoryExtensions?: boolean;
  /** Enable debugging tools. */
  categoryDebugging?: boolean;
  /** Enable memory tools. */
  categoryMemory?: boolean;
  /** Enable memory debugging tools. */
  memoryDebugging?: boolean;
  /** Enable coordinate-based vision tools. */
  experimentalVision?: boolean;
  /** Enable automation over DevTools targets. */
  experimentalDevtools?: boolean;
  /** Include background pages and webviews in page listings. */
  experimentalIncludeAllPages?: boolean;
  /** Use legacy ffmpeg-based screencast recording. */
  experimentalScreencast?: boolean;
  /** Frames per second for screencast recording. */
  screencastFps?: number;
}

export interface DevToolsClient extends DevToolsSdkTools {
  /** Invokes any registered tool by name and returns its structured result plus `text`. */
  callTool<T extends ToolResultBase = ToolResultBase>(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<T>;
  /** Finds the first matching node UID in a snapshot tree or `take_snapshot` result. */
  findUid(
    snapshotOrNode: SnapshotNode | TakeSnapshotToolResult | null | undefined,
    matcher: SnapshotMatcher,
  ): string | null;
  /** Disconnects from an attached browser or closes a launched browser. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSnapshotNode(value: unknown): value is SnapshotNode {
  return isRecord(value);
}

function matchesStringOrRegExp(
  value: unknown,
  matcher: string | RegExp,
  exact: boolean,
): boolean {
  const text = typeof value === 'string' ? value : '';
  if (matcher instanceof RegExp) {
    return matcher.test(text);
  }
  return exact ? text === matcher : text.includes(matcher);
}

/**
 * Finds the first matching node `id` (UID) in an accessibility snapshot tree
 * or a `take_snapshot()` result using breadth-first search.
 */
export function findUid(
  snapshotOrNode: SnapshotNode | TakeSnapshotToolResult | null | undefined,
  matcher: SnapshotMatcher,
): string | null {
  if (!isRecord(snapshotOrNode)) {
    return null;
  }
  const maybeSnapshot = snapshotOrNode['snapshot'];
  const root: SnapshotNode | null = isSnapshotNode(maybeSnapshot)
    ? maybeSnapshot
    : isSnapshotNode(snapshotOrNode)
      ? snapshotOrNode
      : null;
  if (!root) {
    return null;
  }

  const predicate = (node: SnapshotNode): boolean => {
    if (typeof matcher === 'function') {
      return matcher(node);
    }
    if (typeof matcher === 'string' || matcher instanceof RegExp) {
      return matchesStringOrRegExp(node.name, matcher, false);
    }
    if (
      matcher.role !== undefined &&
      !matchesStringOrRegExp(node.role, matcher.role, true)
    ) {
      return false;
    }
    if (
      matcher.name !== undefined &&
      !matchesStringOrRegExp(node.name, matcher.name, false)
    ) {
      return false;
    }
    return true;
  };

  const queue: SnapshotNode[] = [root];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }
    if (typeof current.id === 'string' && predicate(current)) {
      return current.id;
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isSnapshotNode(child)) {
          queue.push(child);
        }
      }
    }
  }
  return null;
}

function extractPages(
  structured: Record<string, unknown>,
): Array<{id: number; selected: boolean}> {
  const rawPages = structured['pages'];
  if (!Array.isArray(rawPages)) {
    return [];
  }
  const pages: Array<{id: number; selected: boolean}> = [];
  for (const item of rawPages) {
    if (isRecord(item) && typeof item['id'] === 'number') {
      pages.push({
        id: item['id'],
        selected: item['selected'] === true,
      });
    }
  }
  return pages;
}

function buildCliArgs(
  options: AttachDevToolsOptions,
): Partial<ParsedArguments> {
  const cliArgs: Partial<ParsedArguments> = {
    experimentalStructuredContent: true,
    usageStatistics: options.usageStatistics ?? false,
    pageIdRouting: options.pageIdRouting ?? true,
  };

  if (options.browserUrl !== undefined) {
    cliArgs.browserUrl = options.browserUrl;
  }
  if (options.wsEndpoint !== undefined) {
    cliArgs.wsEndpoint = options.wsEndpoint;
  }
  if (options.wsHeaders !== undefined) {
    cliArgs.wsHeaders = options.wsHeaders;
  }
  if (options.autoConnect !== undefined) {
    cliArgs.autoConnect = options.autoConnect;
  }
  if (options.channel !== undefined) {
    cliArgs.channel = options.channel;
  }
  if (options.executablePath !== undefined) {
    cliArgs.executablePath = options.executablePath;
  }
  if (options.headless !== undefined) {
    cliArgs.headless = options.headless;
  }
  if (options.isolated !== undefined) {
    cliArgs.isolated = options.isolated;
  }
  if (options.userDataDir !== undefined) {
    cliArgs.userDataDir = options.userDataDir;
  }
  if (options.chromeArg !== undefined) {
    cliArgs.chromeArg = options.chromeArg;
  }
  if (options.ignoreDefaultChromeArg !== undefined) {
    cliArgs.ignoreDefaultChromeArg = options.ignoreDefaultChromeArg;
  }
  if (options.acceptInsecureCerts !== undefined) {
    cliArgs.acceptInsecureCerts = options.acceptInsecureCerts;
  }
  if (options.proxyServer !== undefined) {
    cliArgs.proxyServer = options.proxyServer;
  }
  if (options.viewport !== undefined) {
    cliArgs.viewport = options.viewport;
  }
  if (options.filesystemRoot !== undefined) {
    cliArgs.filesystemRoot = options.filesystemRoot;
  } else if (options.allowUnrestrictedPaths !== false) {
    cliArgs.allowUnrestrictedPaths = true;
  }
  if (options.allowUnrestrictedPaths !== undefined) {
    cliArgs.allowUnrestrictedPaths = options.allowUnrestrictedPaths;
  }
  if (options.redactNetworkHeaders !== undefined) {
    cliArgs.redactNetworkHeaders = options.redactNetworkHeaders;
  }
  if (options.sourceMaps !== undefined) {
    cliArgs.sourceMaps = options.sourceMaps;
  }
  if (options.maxNavigationSaved !== undefined) {
    cliArgs.maxNavigationSaved = options.maxNavigationSaved;
  }
  if (options.performanceCrux !== undefined) {
    cliArgs.performanceCrux = options.performanceCrux;
  }
  if (options.categoryEmulation !== undefined) {
    cliArgs.categoryEmulation = options.categoryEmulation;
  }
  if (options.categoryPerformance !== undefined) {
    cliArgs.categoryPerformance = options.categoryPerformance;
  }
  if (options.categoryNetwork !== undefined) {
    cliArgs.categoryNetwork = options.categoryNetwork;
  }
  if (options.categoryExtensions !== undefined) {
    cliArgs.categoryExtensions = options.categoryExtensions;
  }
  if (options.categoryDebugging !== undefined) {
    cliArgs.categoryDebugging = options.categoryDebugging;
  }
  if (options.categoryMemory !== undefined) {
    cliArgs.categoryMemory = options.categoryMemory;
  }
  if (options.memoryDebugging !== undefined) {
    cliArgs.memoryDebugging = options.memoryDebugging;
  }
  if (options.experimentalVision !== undefined) {
    cliArgs.experimentalVision = options.experimentalVision;
  }
  if (options.experimentalDevtools !== undefined) {
    cliArgs.experimentalDevtools = options.experimentalDevtools;
  }
  if (options.experimentalIncludeAllPages !== undefined) {
    cliArgs.experimentalIncludeAllPages = options.experimentalIncludeAllPages;
  }
  if (options.experimentalScreencast !== undefined) {
    cliArgs.experimentalScreencast = options.experimentalScreencast;
  }
  if (options.screencastFps !== undefined) {
    cliArgs.screencastFps = options.screencastFps;
  }

  return cliArgs;
}

function toArgRecord(args?: object): Record<string, unknown> {
  if (!args) {
    return {};
  }
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) {
      record[key] = value;
    }
  }
  return record;
}

/**
 * Attaches Chrome DevTools tools in-process to an existing Chrome browser
 * (`browserUrl`, `wsEndpoint`, or `autoConnect`) or launches a managed browser.
 */
export async function attachDevTools(
  options: AttachDevToolsOptions = {},
): Promise<DevToolsClient> {
  const cliArgs = buildCliArgs(options);
  const config = ServerConfig.create({
    cliArgs,
    fileArgs: {},
    suppressUsageStatisticsNotice: true,
  });
  const browserManager = new BrowserManager(config);
  const server = await McpServer.from(config, {browserManager});

  const pageScopedTools = new Set<string>();
  for (const tool of createTools(config.resolved)) {
    if (isPageScopedTool(tool)) {
      pageScopedTools.add(tool.name);
    }
  }

  let selectedPageId: number | undefined;

  async function callRaw(
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<ToolResultBase> {
    const result = await server.callTool(name, rawArgs);
    const textParts: string[] = [];
    for (const item of result.content) {
      if (item.type === 'text') {
        textParts.push(item.text);
      }
    }
    const text = textParts.join('\n');
    if (result.isError) {
      throw new Error(`${name} failed: ${text}`);
    }
    const structured: Record<string, unknown> = isRecord(
      result.structuredContent,
    )
      ? result.structuredContent
      : {};
    const pages = extractPages(structured);
    const activePage = pages.find(page => page.selected);
    if (activePage) {
      selectedPageId = activePage.id;
    } else if (
      name === 'select_page' &&
      typeof rawArgs['pageId'] === 'number'
    ) {
      selectedPageId = rawArgs['pageId'];
    }
    return {
      ...structured,
      text,
    };
  }

  async function invoke<T extends ToolResultBase = ToolResultBase>(
    name: string,
    args?: object,
  ): Promise<T> {
    const effectiveArgs = toArgRecord(args);
    if (
      config.resolved.pageIdRouting &&
      pageScopedTools.has(name) &&
      effectiveArgs['pageId'] === undefined
    ) {
      if (selectedPageId === undefined) {
        const listRes = await callRaw('list_pages', {});
        const pages = extractPages(listRes);
        const fallback = pages.find(page => page.selected) ?? pages.at(-1);
        if (fallback) {
          selectedPageId = fallback.id;
        }
      }
      if (selectedPageId !== undefined) {
        effectiveArgs['pageId'] = selectedPageId;
      }
    }
    // callRaw returns ToolResultBase matching the generated per-tool result shape.
    return (await callRaw(name, effectiveArgs)) as T;
  }

  const isAttaching = Boolean(
    options.browserUrl || options.wsEndpoint || options.autoConnect,
  );
  if (isAttaching && options.autoSelectPage !== false) {
    try {
      const listRes = await callRaw('list_pages', {});
      const pages = extractPages(listRes);
      const targetPage = pages.at(-1);
      if (targetPage) {
        await callRaw('select_page', {pageId: targetPage.id});
      }
    } catch (err) {
      await server.close();
      throw err;
    }
  }

  const close = async (): Promise<void> => {
    await server.close();
  };

  const tools = createToolMethods(invoke);

  return {
    ...tools,
    callTool: invoke,
    findUid,
    close,
    [Symbol.asyncDispose]: close,
  };
}
