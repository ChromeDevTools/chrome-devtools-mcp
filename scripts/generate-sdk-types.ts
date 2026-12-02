/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';

import {ServerConfig} from '../out/Default/gen/src/config/ServerConfig.js';
import {zod} from '../out/Default/gen/src/third_party/index.js';
import {
  isPageScopedTool,
  isSlimTool,
} from '../out/Default/gen/src/tools/ToolDefinition.js';
import {
  createTools,
  requiresHiddenFlag,
} from '../out/Default/gen/src/tools/tools.js';

const OUTPUT_PATH = path.join(
  import.meta.dirname,
  '../src/sdk/generated-types.ts',
);

interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema | JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
}

const TOOL_RESULT_TYPES: Record<string, string> = {
  list_pages: 'PagesToolResult',
  select_page: 'PagesToolResult',
  new_page: 'PagesToolResult',
  close_page: 'PagesToolResult',
  navigate_page: 'NavigatePageToolResult',
  resize_page: 'PagesToolResult',
  handle_dialog: 'PagesToolResult',
  list_network_requests: 'ListNetworkRequestsToolResult',
  get_network_request: 'GetNetworkRequestToolResult',
  list_console_messages: 'ListConsoleMessagesToolResult',
  get_console_message: 'GetConsoleMessageToolResult',
  take_snapshot: 'TakeSnapshotToolResult',
  list_extensions: 'ListExtensionsToolResult',
  performance_start_trace: 'PerformanceTraceToolResult',
  performance_stop_trace: 'PerformanceTraceToolResult',
  performance_analyze_insight: 'PerformanceInsightToolResult',
  lighthouse_audit: 'LighthouseToolResult',
};

const SIMPLE_ARRAY_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'unknown',
  'null',
]);

function toPascalCase(name: string): string {
  return name
    .split('_')
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join('');
}

function escapeJsDoc(text: string): string {
  return text.replace(/\*\//g, '*\\/').replace(/\s+/g, ' ').trim();
}

function formatPropertyKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function jsonSchemaToTs(schema: JsonSchema, indent = 0): string {
  if (schema.const !== undefined) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum.map(value => JSON.stringify(value)).join(' | ');
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf.map(sub => jsonSchemaToTs(sub, indent)).join(' | ');
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return schema.oneOf.map(sub => jsonSchemaToTs(sub, indent)).join(' | ');
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    return schema.allOf.map(sub => jsonSchemaToTs(sub, indent)).join(' & ');
  }
  if (Array.isArray(schema.type)) {
    return schema.type
      .map(typeName => jsonSchemaToTs({...schema, type: typeName}, indent))
      .join(' | ');
  }

  switch (schema.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      if (Array.isArray(schema.items)) {
        const tuple = schema.items
          .map(item => jsonSchemaToTs(item, indent))
          .join(', ');
        return `[${tuple}]`;
      }
      const itemType = schema.items
        ? jsonSchemaToTs(schema.items, indent)
        : 'unknown';
      if (SIMPLE_ARRAY_TYPES.has(itemType)) {
        return `${itemType}[]`;
      }
      return `Array<${itemType}>`;
    }
    case 'object': {
      const properties = schema.properties ?? {};
      const entries = Object.entries(properties);
      if (entries.length === 0) {
        if (
          schema.additionalProperties &&
          typeof schema.additionalProperties === 'object'
        ) {
          return `Record<string, ${jsonSchemaToTs(schema.additionalProperties, indent)}>`;
        }
        return 'Record<string, unknown>';
      }
      const required = new Set(schema.required ?? []);
      const pad = ' '.repeat(indent + 2);
      const closePad = ' '.repeat(indent);
      const lines = entries.map(([key, prop]) => {
        const optional = required.has(key) ? '' : '?';
        const propType = jsonSchemaToTs(prop, indent + 2);
        return `${pad}${formatPropertyKey(key)}${optional}: ${propType};`;
      });
      return `{\n${lines.join('\n')}\n${closePad}}`;
    }
    default:
      return 'unknown';
  }
}

function generateSdkTypes(): void {
  const sdkDefaults = ServerConfig.applyDefaults(
    {
      pageIdRouting: true,
      categoryEmulation: true,
      categoryPerformance: true,
      categoryNetwork: true,
      categoryExtensions: true,
      categoryDebugging: true,
      categoryMemory: true,
      memoryDebugging: true,
      experimentalVision: true,
      experimentalDevtools: true,
    },
    {suppressUsageStatisticsNotice: true},
  );

  const tools = createTools(sdkDefaults)
    .filter(tool => !isSlimTool(tool) && !requiresHiddenFlag(tool))
    .sort((a, b) => a.name.localeCompare(b.name));

  const argInterfaces: string[] = [];
  const methodLines: string[] = [];
  const factoryLines: string[] = [];

  for (const tool of tools) {
    const inputSchema = zod.toJSONSchema(zod.object(tool.schema), {
      io: 'input',
      unrepresentable: 'any',
    }) as JsonSchema;
    const properties = inputSchema.properties ?? {};
    const required = new Set(inputSchema.required ?? []);
    if (isPageScopedTool(tool)) {
      // The SDK supplies the active pageId automatically when omitted.
      required.delete('pageId');
    }

    const argsInterfaceName = `${toPascalCase(tool.name)}Args`;
    const propEntries = Object.entries(properties);
    const hasRequiredArgs = propEntries.some(([key]) => required.has(key));

    if (propEntries.length === 0) {
      argInterfaces.push(
        `export type ${argsInterfaceName} = Record<string, never>;`,
      );
    } else {
      const propLines: string[] = [];
      for (const [key, prop] of propEntries) {
        if (prop.description) {
          propLines.push(`  /** ${escapeJsDoc(prop.description)} */`);
        }
        const optional = required.has(key) ? '' : '?';
        const tsType = jsonSchemaToTs(prop, 2);
        propLines.push(`  ${formatPropertyKey(key)}${optional}: ${tsType};`);
      }
      argInterfaces.push(
        `export interface ${argsInterfaceName} {\n${propLines.join('\n')}\n}`,
      );
    }

    const resultType = TOOL_RESULT_TYPES[tool.name] ?? 'ToolResultBase';
    const argsParam =
      propEntries.length === 0
        ? `args?: ${argsInterfaceName}`
        : hasRequiredArgs
          ? `args: ${argsInterfaceName}`
          : `args?: ${argsInterfaceName}`;

    methodLines.push(`  /** ${escapeJsDoc(tool.description)} */`);
    methodLines.push(`  ${tool.name}(${argsParam}): Promise<${resultType}>;`);
    factoryLines.push(
      `    ${tool.name}: args => invoke<${resultType}>('${tool.name}', args),`,
    );
  }

  const content = `/**
 * @license
 * Copyright ${new Date().getFullYear()} Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* eslint-disable @typescript-eslint/naming-convention */

/**
 * @fileoverview
 * WARNING: This file is auto-generated by 'npm run sdk:generate'.
 * Do not edit this file manually.
 */

export interface ToolResultBase {
  text: string;
  message?: string;
  reconnected?: boolean;
  errorMessage?: string;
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
  links?: Array<{
    link: string;
    linkTitle: string;
  }>;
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

export interface ExtensionSummary {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  path: string;
}

export interface PagesToolResult extends ToolResultBase {
  pages?: PageSummary[];
}

export interface NavigatePageToolResult extends PagesToolResult {
  navigatedToUrl?: string;
  sameDocument?: boolean;
}

export interface ListNetworkRequestsToolResult extends ToolResultBase {
  networkRequests: NetworkRequestSummary[];
  pagination?: PaginationInfo;
}

export interface GetNetworkRequestToolResult extends ToolResultBase {
  networkRequest?: NetworkRequestDetail;
}

export interface ListConsoleMessagesToolResult extends ToolResultBase {
  consoleMessages: ConsoleMessageSummary[];
  pagination?: PaginationInfo;
}

export interface GetConsoleMessageToolResult extends ToolResultBase {
  consoleMessage?: ConsoleMessageDetail;
}

export interface TakeSnapshotToolResult extends ToolResultBase {
  snapshot?: SnapshotNode;
  snapshotFilePath?: string;
}

export interface ListExtensionsToolResult extends ToolResultBase {
  extensions?: ExtensionSummary[];
}

export interface PerformanceTraceToolResult extends ToolResultBase {
  traceSummary?: string;
  traceInsights?: Array<{
    insightName: string;
    insightKey?: string;
  }>;
}

export interface PerformanceInsightToolResult extends ToolResultBase {
  traceInsight?: string;
  error?: string;
}

export interface LighthouseToolResult extends ToolResultBase {
  lighthouseResult?: Record<string, unknown>;
}

${argInterfaces.join('\n\n')}

export interface DevToolsSdkTools {
${methodLines.join('\n')}
}

export type ToolInvoker = <T extends ToolResultBase = ToolResultBase>(
  name: string,
  args?: object,
) => Promise<T>;

export function createToolMethods(invoke: ToolInvoker): DevToolsSdkTools {
  return {
${factoryLines.join('\n')}
  };
}
`;

  fs.mkdirSync(path.dirname(OUTPUT_PATH), {recursive: true});
  fs.writeFileSync(OUTPUT_PATH, content);
  console.log(
    `Generated SDK types for ${tools.length} tools at ${path.relative(process.cwd(), OUTPUT_PATH)}`,
  );
}

generateSdkTypes();
