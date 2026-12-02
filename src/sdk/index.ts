/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {BrowserManager} from '../BrowserManager.js';
import type {ParsedArguments} from '../config/mcp-options.js';
import {ServerConfig} from '../config/ServerConfig.js';
import {McpServer} from '../index.js';
import {isPageScopedTool, isSlimTool} from '../tools/ToolDefinition.js';
import {createTools} from '../tools/tools.js';

import type {DevToolsSdkTools} from './tools.js';

export type {DevToolsSdkTools} from './tools.js';

export interface ImageData {
  data: string;
  mimeType: string;
}

export interface CssProperty {
  name: string;
  value: string;
  resolvedValue?: string;
  status: 'active' | 'overloaded' | 'invalid' | 'disabled';
  important?: boolean;
}

export interface CssStyleRule {
  type: string;
  selector?: string;
  source?: string;
  isUserAgent?: boolean;
  properties?: CssProperty[] | Record<string, string>;
  [key: string]: unknown;
}

export interface MatchedCssStyles {
  element: {
    uid: string;
    selector: string;
  };
  rules: CssStyleRule[];
}

export interface ToolResultBase {
  text: string;
  message?: string;
  reconnected?: boolean;
  errorMessage?: string;
  images?: ImageData[];
  [key: string]: unknown;
}

export interface PageSummary {
  id: number;
  url: string;
  title: string;
  selected: boolean;
  isolatedContext?: string;
  webauthn?: string;
}

export interface PaginationInfo {
  currentPage: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startIndex: number;
  endIndex: number;
  invalidPage: boolean;
}

export interface NetworkRequestSummary {
  requestId?: number | string;
  method: string;
  url: string;
  status: string;
  selectedInDevToolsUI?: boolean;
}

export interface NetworkRequestDetail extends NetworkRequestSummary {
  requestHeaders: Record<string, string>;
  requestBody?: string;
  requestBodyFilePath?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  responseBodyFilePath?: string;
  failure?: string;
  redirectChain?: NetworkRequestSummary[];
}

export interface ConsoleMessageSummary {
  type: string;
  text?: string;
  title?: string;
  argsCount?: number;
  id: number;
  count?: number;
  stackTrace?: string;
}

export interface ConsoleMessageDetail extends ConsoleMessageSummary {
  args?: string[];
  description?: string;
  links?: Array<{link: string; linkTitle: string}>;
  affectedResources?: Array<{
    uid?: string;
    data?: unknown;
    request?: string | number;
  }>;
}

export interface SnapshotNode {
  id?: string;
  role?: string;
  name?: string;
  children?: SnapshotNode[];
  [key: string]: unknown;
}

export type SnapshotMatcher =
  | string
  | RegExp
  | {role?: string | RegExp; name?: string | RegExp}
  | ((node: SnapshotNode) => boolean);

export interface AttachDevToolsOptions {
  browserUrl?: string;
  wsEndpoint?: string;
  wsHeaders?: Record<string, string>;
  autoConnect?: boolean;
  channel?: 'stable' | 'canary' | 'beta' | 'dev';
  executablePath?: string;
  headless?: boolean;
  isolated?: boolean;
  userDataDir?: string;
  chromeArg?: string[];
  acceptInsecureCerts?: boolean;
  proxyServer?: string;
  viewport?: {width: number; height: number};
  /** Automatically select the active page on attach so collectors are armed. Defaults to `true`. */
  autoSelectPage?: boolean;
  pageIdRouting?: boolean;
  filesystemRoot?: string[];
  allowUnrestrictedPaths?: boolean;
  usageStatistics?: boolean;
  /** Additional chrome-devtools-mcp server configuration flags. */
  serverOptions?: Record<string, unknown>;
}

export interface DevToolsClient extends DevToolsSdkTools {
  callTool<T extends ToolResultBase = ToolResultBase>(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<T>;
  findUid(
    snapshotOrNode: SnapshotNode | {snapshot?: SnapshotNode} | null | undefined,
    matcher: SnapshotMatcher,
  ): string | null;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function matchesText(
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
  snapshotOrNode: SnapshotNode | {snapshot?: SnapshotNode} | null | undefined,
  matcher: SnapshotMatcher,
): string | null {
  if (!isRecord(snapshotOrNode)) {
    return null;
  }
  const maybeSnapshot = snapshotOrNode['snapshot'];
  const root: SnapshotNode = isRecord(maybeSnapshot)
    ? maybeSnapshot
    : snapshotOrNode;

  const matches = (node: SnapshotNode): boolean => {
    if (typeof matcher === 'function') {
      return matcher(node);
    }
    if (typeof matcher === 'string' || matcher instanceof RegExp) {
      return matchesText(node.name, matcher, false);
    }
    if (
      matcher.role !== undefined &&
      !matchesText(node.role, matcher.role, true)
    ) {
      return false;
    }
    if (
      matcher.name !== undefined &&
      !matchesText(node.name, matcher.name, false)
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
    if (typeof current.id === 'string' && matches(current)) {
      return current.id;
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isRecord(child)) {
          queue.push(child);
        }
      }
    }
  }
  return null;
}

function parseEvaluateScriptResult(text: string): {
  hasResult: boolean;
  value: unknown;
} {
  const match = text.match(
    /(?:^|\n)Script ran on page and returned:\n```json\n([\s\S]*?)\n```(?:\n|$)/,
  );
  if (!match) {
    return {hasResult: false, value: undefined};
  }
  const raw = match[1];
  if (raw === 'undefined') {
    return {hasResult: true, value: undefined};
  }
  try {
    return {hasResult: true, value: JSON.parse(raw)};
  } catch {
    return {hasResult: false, value: undefined};
  }
}

function isMissingPageError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /No page found|selected page has been closed|Page \d+ is closed/i.test(
    msg,
  );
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
      pages.push({id: item['id'], selected: item['selected'] === true});
    }
  }
  return pages;
}

/**
 * Attaches Chrome DevTools tools in-process to an existing Chrome browser
 * (`browserUrl`, `wsEndpoint`, or `autoConnect`) or launches a managed browser.
 */
export async function attachDevTools(
  options: AttachDevToolsOptions = {},
): Promise<DevToolsClient> {
  const {autoSelectPage = true, serverOptions, ...directOptions} = options;
  const isAttaching = Boolean(
    options.browserUrl || options.wsEndpoint || options.autoConnect,
  );
  const cliArgs: Partial<ParsedArguments> = {
    experimentalStructuredContent: true,
    usageStatistics: false,
    pageIdRouting: true,
    ...(directOptions.filesystemRoot === undefined &&
    directOptions.allowUnrestrictedPaths !== false
      ? {allowUnrestrictedPaths: true}
      : {}),
    ...serverOptions,
    ...directOptions,
  };

  const config = ServerConfig.create({
    cliArgs,
    fileArgs: {},
    suppressUsageStatisticsNotice: true,
  });
  const browserManager = new BrowserManager(config);
  const server = await McpServer.from(config, {
    browserManager,
    autoInitNewPages: isAttaching && autoSelectPage,
  });

  const tools = createTools(config.resolved).filter(tool => !isSlimTool(tool));
  const autoPageIdTools = new Set(
    tools
      .filter(tool => isPageScopedTool(tool) || tool.name === 'evaluate_script')
      .map(tool => tool.name),
  );

  let selectedPageId: number | undefined;

  async function callRaw(
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<ToolResultBase> {
    const result = await server.callTool(name, rawArgs);
    const text = result.content
      .filter(item => item.type === 'text')
      .map(item => item.text)
      .join('\n');
    if (result.isError) {
      throw new Error(`${name} failed: ${text}`);
    }
    const images: ImageData[] = [];
    for (const item of result.content) {
      if (
        item.type === 'image' &&
        typeof item.data === 'string' &&
        typeof item.mimeType === 'string'
      ) {
        images.push({data: item.data, mimeType: item.mimeType});
      }
    }
    const structured = isRecord(result.structuredContent)
      ? result.structuredContent
      : {};
    const hasPagesField = Array.isArray(structured['pages']);
    const pages = extractPages(structured);
    const activePage = pages.find(page => page.selected);
    if (activePage) {
      selectedPageId = activePage.id;
    } else if (hasPagesField && pages.length === 0) {
      selectedPageId = undefined;
    } else if (
      name === 'select_page' &&
      typeof rawArgs['pageId'] === 'number'
    ) {
      selectedPageId = rawArgs['pageId'];
    }
    const out: ToolResultBase = {...structured, text};
    if (name === 'list_pages' && !Array.isArray(out['pages'])) {
      out['pages'] = [];
    }
    if (images.length > 0) {
      out.images = images;
    }
    if (name === 'evaluate_script' && !('result' in out)) {
      const parsed = parseEvaluateScriptResult(text);
      if (parsed.hasResult) {
        out['result'] = parsed.value;
      }
    }
    return out;
  }

  async function refreshSelectedPageId(): Promise<number | undefined> {
    const pages = extractPages(await callRaw('list_pages', {}));
    selectedPageId = (pages.find(p => p.selected) ?? pages.at(-1))?.id;
    return selectedPageId;
  }

  async function invoke<T extends ToolResultBase = ToolResultBase>(
    name: string,
    args?: object,
  ): Promise<T> {
    const effectiveArgs: Record<string, unknown> = {};
    if (args) {
      for (const [key, value] of Object.entries(args)) {
        if (value !== undefined) {
          effectiveArgs[key] = value;
        }
      }
    }
    const shouldAutoPageId =
      config.resolved.pageIdRouting &&
      autoPageIdTools.has(name) &&
      effectiveArgs['pageId'] === undefined &&
      effectiveArgs['serviceWorkerId'] === undefined;

    if (shouldAutoPageId) {
      if (selectedPageId === undefined) {
        await refreshSelectedPageId();
      }
      if (selectedPageId === undefined) {
        throw new Error(
          `No open page found for ${name}. Open a page first (for example via browser.newPage() or cd4a.new_page({url})).`,
        );
      }
      effectiveArgs['pageId'] = selectedPageId;
    }

    try {
      return (await callRaw(name, effectiveArgs)) as T;
    } catch (err) {
      if (shouldAutoPageId && isMissingPageError(err)) {
        const previousPageId = effectiveArgs['pageId'];
        const nextPageId = await refreshSelectedPageId();
        if (nextPageId !== undefined && nextPageId !== previousPageId) {
          effectiveArgs['pageId'] = nextPageId;
          return (await callRaw(name, effectiveArgs)) as T;
        }
      }
      throw err;
    }
  }

  if (isAttaching && autoSelectPage) {
    try {
      const targetPage = extractPages(await callRaw('list_pages', {})).at(-1);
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

  const client: Record<string, unknown> = {
    callTool: invoke,
    findUid,
    close,
    [Symbol.asyncDispose]: close,
  };
  for (const tool of tools) {
    client[tool.name] = (args?: object) => invoke(tool.name, args);
  }
  return client as unknown as DevToolsClient;
}
