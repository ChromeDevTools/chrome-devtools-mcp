/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {StructuredCssStyles} from '../formatters/CssFormatter.js';
import {zod} from '../third_party/index.js';

import type {ToolSchema} from './ToolDefinition.js';

export type SnapshotPrimitiveAttribute = string | number | boolean;

export interface SnapshotJsonNode {
  id?: string;
  role?: string;
  name?: string;
  children?: SnapshotJsonNode[];
  [key: string]: SnapshotPrimitiveAttribute | SnapshotJsonNode[] | undefined;
}

export interface PaginationOutput {
  currentPage: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startIndex: number;
  endIndex: number;
  invalidPage: boolean;
}

export interface ConsoleMessageConcise {
  id: number;
  type: string;
  text: string;
  argsCount: number;
  count?: number;
  stackTrace?: string;
}

export interface ConsoleMessageDetailed extends ConsoleMessageConcise {
  args: string[];
}

export interface AffectedResource {
  uid?: string;
  data?: unknown;
  request?: string | number;
}

export interface IssueConcise {
  id: number;
  type: 'issue';
  title?: string;
  count: number;
}

export interface IssueDetailed extends IssueConcise {
  description?: string;
  links?: Array<{
    link: string;
    linkTitle: string;
  }>;
  affectedResources: AffectedResource[];
}

export interface NetworkRequestConcise {
  requestId?: number | string;
  method: string;
  url: string;
  status: string;
  selectedInDevToolsUI?: boolean;
}

export interface NetworkRequestDetailed extends NetworkRequestConcise {
  requestHeaders: Record<string, string>;
  requestBody?: string;
  requestBodyFilePath?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  responseBodyFilePath?: string;
  failure?: string;
  redirectChain?: NetworkRequestConcise[];
}

export interface WebMcpToolSummary {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

interface LazyOutputSchemas {
  ambient: ToolSchema;
  action: ToolSchema;
  typeText: ToolSchema;
  waitFor: ToolSchema;
  takeSnapshot: ToolSchema;
  message: ToolSchema;
  executeThirdPartyTool: ToolSchema;
  cssStyles: ToolSchema;
  listConsoleMessages: ToolSchema;
  getConsoleMessage: ToolSchema;
  listNetworkRequests: ToolSchema;
  getNetworkRequest: ToolSchema;
  listWebMcpTools: ToolSchema;
  listThirdPartyTools: ToolSchema;
}

let cachedSchemas: LazyOutputSchemas | undefined;

/**
 * Lazily builds Zod output schemas on first use so idle MCP server startup
 * allocates zero schema objects unless `--experimentalStructuredContent` is
 * enabled.
 */
function getOutputSchemas(): LazyOutputSchemas {
  if (cachedSchemas) {
    return cachedSchemas;
  }

  /* eslint-disable @local/enforce-zod-schema -- outputSchema describes nested structuredContent JSON objects. */
  const paginationOutputObjectSchema: zod.ZodType<PaginationOutput> = zod
    .object({
      currentPage: zod.number(),
      totalPages: zod.number(),
      hasNextPage: zod.boolean(),
      hasPreviousPage: zod.boolean(),
      startIndex: zod.number(),
      endIndex: zod.number(),
      invalidPage: zod.boolean(),
    })
    .strict();

  const snapshotNodeSchema: zod.ZodType<SnapshotJsonNode> = zod.lazy(() =>
    zod
      .object({
        id: zod.string().optional(),
        role: zod.string().optional(),
        name: zod.string().optional(),
        children: zod.array(snapshotNodeSchema).optional(),
      })
      .catchall(zod.union([zod.string(), zod.number(), zod.boolean()])),
  );

  const cssPropertyStatusSchema = zod.enum([
    'active',
    'overloaded',
    'invalid',
    'disabled',
  ]);

  const cssNodeRefSchema = zod
    .object({
      selector: zod.string(),
      uid: zod.string().optional(),
    })
    .strict();

  const ancestorCssRuleSchema = zod.union([
    zod
      .object({
        type: zod.literal('layer'),
        name: zod.string().optional(),
      })
      .strict(),
    zod
      .object({
        type: zod.enum(['media', 'supports', 'navigation']),
        query: zod.string(),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('scope'),
        query: zod.string().optional(),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('container'),
        query: zod.string(),
        name: zod.string().optional(),
        container: cssNodeRefSchema.optional(),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('starting-style'),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('nesting'),
        selector: zod.string(),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('at-rule'),
        atRuleType: zod.string(),
        name: zod.string().optional(),
      })
      .strict(),
  ]);

  const structuredCssPropertySchema = zod
    .object({
      name: zod.string(),
      value: zod.string(),
      resolvedValue: zod.string().optional(),
      status: cssPropertyStatusSchema,
      important: zod.boolean().optional(),
    })
    .strict();

  const keyframeStepSchema = zod
    .object({
      keyText: zod.string(),
      source: zod.string().optional(),
      properties: zod.array(structuredCssPropertySchema),
    })
    .strict();

  const cascadeRuleSchema = zod.union([
    zod
      .object({
        type: zod.literal('computed'),
        properties: zod.record(zod.string(), zod.string()),
      })
      .strict(),
    zod
      .object({
        type: zod.enum(['inline', 'attributes', 'transition']),
        selector: zod.string(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('animation'),
        name: zod.string().optional(),
        selector: zod.string(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('matched'),
        selector: zod.string(),
        matchingSelectors: zod.array(zod.string()).optional(),
        source: zod.string().optional(),
        isUserAgent: zod.boolean().optional(),
        ancestors: zod.array(ancestorCssRuleSchema).optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('inherited'),
        node: cssNodeRefSchema,
        selector: zod.string().optional(),
        matchingSelectors: zod.array(zod.string()).optional(),
        source: zod.string().optional(),
        ancestors: zod.array(ancestorCssRuleSchema).optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('pseudo'),
        pseudoType: zod.string(),
        node: cssNodeRefSchema.optional(),
        selector: zod.string().optional(),
        matchingSelectors: zod.array(zod.string()).optional(),
        source: zod.string().optional(),
        ancestors: zod.array(ancestorCssRuleSchema).optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('keyframes'),
        name: zod.string(),
        selector: zod.string(),
        source: zod.string().optional(),
        keyframes: zod.array(keyframeStepSchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('at-rule'),
        atRuleType: zod.string(),
        name: zod.string().optional(),
        subsection: zod.string().optional(),
        selector: zod.string(),
        source: zod.string().optional(),
        ancestors: zod.array(ancestorCssRuleSchema).optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('position-try'),
        name: zod.string(),
        active: zod.boolean(),
        selector: zod.string(),
        source: zod.string().optional(),
        ancestors: zod.array(ancestorCssRuleSchema).optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('property'),
        name: zod.string(),
        selector: zod.string(),
        source: zod.string().optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
    zod
      .object({
        type: zod.literal('function'),
        name: zod.string(),
        selector: zod.string(),
        source: zod.string().optional(),
        properties: zod.array(structuredCssPropertySchema),
      })
      .strict(),
  ]);

  const structuredCssStylesSchema: zod.ZodType<StructuredCssStyles> = zod
    .object({
      element: zod
        .object({
          uid: zod.string(),
          selector: zod.string(),
        })
        .strict(),
      rules: zod.array(cascadeRuleSchema),
    })
    .strict();

  const consoleMessageConciseShape = {
    id: zod.number(),
    type: zod.string(),
    text: zod.string(),
    argsCount: zod.number(),
    count: zod.number().optional(),
    stackTrace: zod.string().optional(),
  };

  const consoleMessageConciseSchema: zod.ZodType<ConsoleMessageConcise> = zod
    .object(consoleMessageConciseShape)
    .strict();

  const consoleMessageDetailedSchema: zod.ZodType<ConsoleMessageDetailed> = zod
    .object({
      ...consoleMessageConciseShape,
      args: zod.array(zod.string()),
    })
    .strict();

  const affectedResourceSchema: zod.ZodType<AffectedResource> = zod
    .object({
      uid: zod.string().optional(),
      data: zod.unknown().optional(),
      request: zod.union([zod.string(), zod.number()]).optional(),
    })
    .strict();

  const issueConciseShape = {
    id: zod.number(),
    type: zod.literal('issue'),
    title: zod.string().optional(),
    count: zod.number(),
  };

  const issueConciseSchema: zod.ZodType<IssueConcise> = zod
    .object(issueConciseShape)
    .strict();

  const issueLinkSchema = zod
    .object({
      link: zod.string(),
      linkTitle: zod.string(),
    })
    .strict();

  const issueDetailedSchema: zod.ZodType<IssueDetailed> = zod
    .object({
      ...issueConciseShape,
      description: zod.string().optional(),
      links: zod.array(issueLinkSchema).optional(),
      affectedResources: zod.array(affectedResourceSchema),
    })
    .strict();

  const networkRequestConciseShape = {
    requestId: zod.union([zod.number(), zod.string()]).optional(),
    method: zod.string(),
    url: zod.string(),
    status: zod.string(),
    selectedInDevToolsUI: zod.boolean().optional(),
  };

  const networkRequestConciseSchema: zod.ZodType<NetworkRequestConcise> = zod
    .object(networkRequestConciseShape)
    .strict();

  const networkRequestDetailedSchema: zod.ZodType<NetworkRequestDetailed> = zod
    .object({
      ...networkRequestConciseShape,
      requestHeaders: zod.record(zod.string(), zod.string()),
      requestBody: zod.string().optional(),
      requestBodyFilePath: zod.string().optional(),
      responseHeaders: zod.record(zod.string(), zod.string()).optional(),
      responseBody: zod.string().optional(),
      responseBodyFilePath: zod.string().optional(),
      failure: zod.string().optional(),
      redirectChain: zod.array(networkRequestConciseSchema).optional(),
    })
    .strict();

  const webMcpToolSummarySchema: zod.ZodType<WebMcpToolSummary> = zod
    .object({
      name: zod.string(),
      description: zod.string().optional(),
      inputSchema: zod.record(zod.string(), zod.unknown()).optional(),
      annotations: zod.record(zod.string(), zod.unknown()).optional(),
    })
    .strict();

  const thirdPartyToolItemSchema = zod
    .object({
      name: zod.string(),
      description: zod.string(),
      inputSchema: zod.record(zod.string(), zod.unknown()).optional(),
    })
    .strict();

  const thirdPartyToolGroupSchema = zod
    .object({
      name: zod.string(),
      description: zod.string(),
      tools: zod.array(thirdPartyToolItemSchema),
    })
    .strict();

  const structuredOpenedPageSchema = zod
    .object({
      id: zod.number().optional(),
      url: zod.string(),
      title: zod.string(),
      selected: zod.boolean(),
      isolatedContext: zod.string().optional(),
      webauthn: zod.string().optional(),
    })
    .strict();

  const structuredDialogSchema = zod
    .object({
      type: zod.string(),
      message: zod.string(),
      defaultValue: zod.string().optional(),
    })
    .strict();

  const structuredViewportSchema = zod
    .object({
      width: zod.number(),
      height: zod.number(),
      deviceScaleFactor: zod.number().optional(),
      isMobile: zod.boolean().optional(),
      isLandscape: zod.boolean().optional(),
      hasTouch: zod.boolean().optional(),
    })
    .strict();

  const structuredGeolocationSchema = zod
    .object({
      latitude: zod.number(),
      longitude: zod.number(),
    })
    .strict();

  const ambient: ToolSchema = {
    message: zod.string().optional(),
    reconnected: zod.boolean().optional(),
    openedPages: zod.array(structuredOpenedPageSchema).optional(),
    dialog: structuredDialogSchema.optional(),
    networkConditions: zod.string().optional(),
    navigationTimeout: zod.number().optional(),
    geolocation: structuredGeolocationSchema.optional(),
    viewport: structuredViewportSchema.optional(),
    userAgent: zod.string().optional(),
    cpuThrottlingRate: zod.number().optional(),
    colorScheme: zod.string().optional(),
    forcedColors: zod.string().optional(),
    prefersContrast: zod.string().optional(),
    prefersReducedMotion: zod.string().optional(),
    consoleErrors: zod
      .array(zod.union([consoleMessageConciseSchema, issueConciseSchema]))
      .optional(),
    snapshotFilePath: zod.string().optional(),
    errorMessage: zod.string().optional(),
  };

  cachedSchemas = {
    ambient,
    action: {
      navigatedToUrl: zod.string().optional(),
      dialogHandled: zod.boolean().optional(),
      snapshot: snapshotNodeSchema.optional(),
    },
    typeText: {
      navigatedToUrl: zod.string().optional(),
      dialogHandled: zod.boolean().optional(),
    },
    waitFor: {
      snapshot: snapshotNodeSchema.optional(),
    },
    takeSnapshot: {
      snapshot: snapshotNodeSchema.optional(),
    },
    message: {
      message: zod.string().optional(),
    },
    executeThirdPartyTool: {
      message: zod.string().optional(),
      snapshot: snapshotNodeSchema.optional(),
    },
    cssStyles: {
      matchedStyles: structuredCssStylesSchema,
      pagination: paginationOutputObjectSchema.optional(),
    },
    listConsoleMessages: {
      consoleMessages: zod.array(
        zod.union([consoleMessageConciseSchema, issueConciseSchema]),
      ),
      pagination: paginationOutputObjectSchema.optional(),
    },
    getConsoleMessage: {
      consoleMessage: zod
        .union([consoleMessageDetailedSchema, issueDetailedSchema])
        .optional(),
    },
    listNetworkRequests: {
      networkRequests: zod.array(networkRequestConciseSchema),
      pagination: paginationOutputObjectSchema.optional(),
    },
    getNetworkRequest: {
      networkRequest: networkRequestDetailedSchema.optional(),
      message: zod.string().optional(),
    },
    listWebMcpTools: {
      webmcpTools: zod.array(webMcpToolSummarySchema).optional(),
    },
    listThirdPartyTools: {
      thirdPartyDeveloperTools: zod.array(thirdPartyToolGroupSchema).optional(),
    },
  };
  /* eslint-enable @local/enforce-zod-schema */

  return cachedSchemas;
}

export const actionOutputSchema = (): ToolSchema => getOutputSchemas().action;
export const typeTextOutputSchema = (): ToolSchema =>
  getOutputSchemas().typeText;
export const waitForOutputSchema = (): ToolSchema => getOutputSchemas().waitFor;
export const takeSnapshotOutputSchema = (): ToolSchema =>
  getOutputSchemas().takeSnapshot;
export const messageOutputSchema = (): ToolSchema => getOutputSchemas().message;
export const executeThirdPartyToolOutputSchema = (): ToolSchema =>
  getOutputSchemas().executeThirdPartyTool;
export const cssStylesOutputSchema = (): ToolSchema =>
  getOutputSchemas().cssStyles;
export const listConsoleMessagesOutputSchema = (): ToolSchema =>
  getOutputSchemas().listConsoleMessages;
export const getConsoleMessageOutputSchema = (): ToolSchema =>
  getOutputSchemas().getConsoleMessage;
export const listNetworkRequestsOutputSchema = (): ToolSchema =>
  getOutputSchemas().listNetworkRequests;
export const getNetworkRequestOutputSchema = (): ToolSchema =>
  getOutputSchemas().getNetworkRequest;
export const listWebMcpToolsOutputSchema = (): ToolSchema =>
  getOutputSchemas().listWebMcpTools;
export const listThirdPartyToolsOutputSchema = (): ToolSchema =>
  getOutputSchemas().listThirdPartyTools;

/**
 * Builds a strict runtime Zod object schema combining ambient `McpResponse`
 * fields with a tool's declared `outputSchema`.
 */
export function buildStrictRuntimeOutputSchema(
  outputSchema: ToolSchema,
): zod.ZodObject<zod.ZodRawShape, zod.core.$strict> {
  /* eslint-disable @local/enforce-zod-schema -- outputSchema describes nested structuredContent JSON objects. */
  return zod
    .object({
      ...getOutputSchemas().ambient,
      ...outputSchema,
    })
    .strict();
  /* eslint-enable @local/enforce-zod-schema */
}
