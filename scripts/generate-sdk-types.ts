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

const OUTPUT_PATH = path.join(import.meta.dirname, '../src/sdk/tools.d.ts');

interface JsonSchema {
  type?: string | string[];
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

const PAGES_RESULT = 'ToolResultBase & {pages?: PageSummary[]}';
const TOOL_RESULTS: Record<string, string> = {
  list_pages: 'ToolResultBase & {pages: PageSummary[]}',
  select_page: PAGES_RESULT,
  new_page: PAGES_RESULT,
  close_page: PAGES_RESULT,
  resize_page: PAGES_RESULT,
  handle_dialog: PAGES_RESULT,
  navigate_page:
    'ToolResultBase & {pages?: PageSummary[]; navigatedToUrl?: string; sameDocument?: boolean}',
  evaluate_script: 'ToolResultBase & {result?: unknown}',
  get_css_styles:
    'ToolResultBase & {matchedStyles?: MatchedCssStyles; pagination?: PaginationInfo}',
  list_network_requests:
    'ToolResultBase & {networkRequests: NetworkRequestSummary[]; pagination?: PaginationInfo}',
  get_network_request:
    'ToolResultBase & {networkRequest?: NetworkRequestDetail}',
  list_console_messages:
    'ToolResultBase & {consoleMessages: ConsoleMessageSummary[]; pagination?: PaginationInfo}',
  get_console_message:
    'ToolResultBase & {consoleMessage?: ConsoleMessageDetail}',
  take_screenshot: 'ToolResultBase & {images?: ImageData[]}',
  take_snapshot:
    'ToolResultBase & {snapshot?: SnapshotNode; snapshotFilePath?: string}',
};

const SIMPLE_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'unknown',
  'null',
]);

function formatKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function toTs(schema: JsonSchema): string {
  if (schema.const !== undefined) {
    return JSON.stringify(schema.const);
  }
  if (schema.enum?.length) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }
  if (schema.anyOf?.length) {
    return schema.anyOf.map(toTs).join(' | ');
  }
  if (schema.oneOf?.length) {
    return schema.oneOf.map(toTs).join(' | ');
  }
  if (schema.allOf?.length) {
    return schema.allOf.map(toTs).join(' & ');
  }
  if (Array.isArray(schema.type)) {
    return schema.type.map(type => toTs({...schema, type})).join(' | ');
  }
  switch (schema.type) {
    case 'string':
    case 'boolean':
    case 'null':
      return schema.type;
    case 'number':
    case 'integer':
      return 'number';
    case 'array': {
      if (Array.isArray(schema.items)) {
        return `[${schema.items.map(toTs).join(', ')}]`;
      }
      const item = schema.items ? toTs(schema.items) : 'unknown';
      return SIMPLE_TYPES.has(item) ? `${item}[]` : `Array<${item}>`;
    }
    case 'object': {
      const entries = Object.entries(schema.properties ?? {});
      if (entries.length === 0) {
        return schema.additionalProperties &&
          typeof schema.additionalProperties === 'object'
          ? `Record<string, ${toTs(schema.additionalProperties)}>`
          : 'Record<string, unknown>';
      }
      const required = new Set(schema.required ?? []);
      const fields = entries.map(
        ([k, v]) => `${formatKey(k)}${required.has(k) ? '' : '?'}: ${toTs(v)}`,
      );
      return `{${fields.join('; ')}}`;
    }
    default:
      return 'unknown';
  }
}

function formatJsDoc(description: string): string {
  const normalized = description
    .replace(/\*\//g, '* /')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized ? `  /** ${normalized} */\n` : '';
}

function generateSdkTypes(): void {
  const defaults = ServerConfig.applyDefaults(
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

  const tools = createTools(defaults)
    .filter(tool => !isSlimTool(tool) && !requiresHiddenFlag(tool))
    .sort((a, b) => a.name.localeCompare(b.name));

  const methods: string[] = [];
  for (const tool of tools) {
    const schema = zod.toJSONSchema(zod.object(tool.schema), {
      io: 'input',
      unrepresentable: 'any',
    }) as JsonSchema;
    const required = new Set(schema.required ?? []);
    if (isPageScopedTool(tool) || tool.name === 'evaluate_script') {
      required.delete('pageId');
    }
    const entries = Object.entries(schema.properties ?? {});
    const hasRequired = entries.some(([k]) => required.has(k));
    const argsType =
      entries.length === 0
        ? 'Record<string, never>'
        : toTs({...schema, required: [...required]});
    const param = `args${hasRequired ? '' : '?'}: ${argsType}`;
    const result = TOOL_RESULTS[tool.name] ?? 'ToolResultBase';
    methods.push(
      `${formatJsDoc(tool.description)}  ${tool.name}(${param}): Promise<${result}>;`,
    );
  }

  const content = `/**
 * @license
 * Copyright ${new Date().getFullYear()} Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* eslint-disable @typescript-eslint/naming-convention */

/**
 * @file Auto-generated by 'npm run sdk:generate'. Do not edit manually.
 */

import type {
  ConsoleMessageDetail,
  ConsoleMessageSummary,
  ImageData,
  MatchedCssStyles,
  NetworkRequestDetail,
  NetworkRequestSummary,
  PageSummary,
  PaginationInfo,
  SnapshotNode,
  ToolResultBase,
} from './index.js';

export interface DevToolsSdkTools {
${methods.join('\n')}
}
`;

  fs.mkdirSync(path.dirname(OUTPUT_PATH), {recursive: true});
  fs.writeFileSync(OUTPUT_PATH, content);
  console.log(`Generated ${tools.length} SDK tool types at src/sdk/tools.d.ts`);
}

generateSdkTypes();
