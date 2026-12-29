// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {zod, ajv, type JSONSchema7} from '../third_party/index.js';
import {zodTransform} from '../utils/zod.js';

import {ToolCategory} from './categories.js';
import {
  definePageTool,
  jsonObjectTransform,
  type PageToolFactory,
} from './ToolDefinition.js';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JSONSchema7;
}

export interface ToolGroup<T extends ToolDefinition> {
  name: string;
  description?: string;
  tools: T[];
}

export type ToolGroups = Array<ToolGroup<ToolDefinition>>;

const DRAFT_07_META_SCHEMA = 'http://json-schema.org/draft-07/schema';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    __dtmcp?: {
      toolGroups?: Array<
        ToolGroup<
          ToolDefinition & {
            execute: (args: Record<string, unknown>) => unknown;
          }
        >
      >;
      stashedElements?: Element[];
      executeTool?: (
        toolName: string,
        args: Record<string, unknown>,
      ) => unknown;
    };
  }
}

export const listThirdPartyDeveloperTools: PageToolFactory = definePageTool(
  () => ({
    name: 'list_3p_developer_tools',
    description: `Lists all third-party developer tools the page exposes for providing runtime information (including debugging WebMCP tools and tools exposed via the 'devtoolstooldiscovery' event).
Third-party developer tools can be called via the 'execute_3p_developer_tool()' MCP tool.
Alternatively, third-party developer tools exposed via the 'devtoolstooldiscovery' event can be executed by calling 'evaluate_script' and adding the
following command to the script:
\`window.__dtmcp.executeTool(toolName, params)\`
This might be helpful when the third-party developer tools return non-serializable values or when composing
third-party developer tools with additional functionality.`,
    annotations: {
      category: ToolCategory.THIRD_PARTY,
      readOnlyHint: true,
    },
    schema: {},
    blockedByDialog: false,
    concurrency: 'page',
    verifyFilesSchema: {},
    handler: async (_request, response) => {
      response.setListThirdPartyDeveloperTools();
    },
  }),
);

export const executeThirdPartyDeveloperTool: PageToolFactory = definePageTool(
  () => ({
    name: 'execute_3p_developer_tool',
    description: `Executes a third-party developer tool exposed by the page.`,
    annotations: {
      category: ToolCategory.THIRD_PARTY,
      readOnlyHint: false,
    },
    schema: {
      toolName: zod.string().describe('The name of the tool to execute'),
      params: zod
        .string()
        .transform(zodTransform(jsonObjectTransform))
        .optional()
        .describe('The JSON-stringified parameters to pass to the tool'),
    },
    blockedByDialog: false,
    concurrency: 'page',
    verifyFilesSchema: {},
    handler: async (request, response) => {
      const toolName = request.params.toolName;
      const params = request.params.params ?? {};

      const toolGroups = await request.page.discoverThirdPartyDeveloperTools();
      let tool;
      if (toolGroups) {
        for (const group of toolGroups) {
          tool = group.tools?.find(t => t.name === toolName);
          if (tool) {
            break;
          }
        }
      }
      if (!tool) {
        throw new Error(`Tool ${toolName} not found`);
      }
      // The schema comes from the inspected page, so the page must not choose
      // the meta-schema: check the schema against the fixed draft-07
      // meta-schema, accept only draft-07, and only then compile it. Use a new
      // strict ajv instance per call so that no `$id` stays registered across
      // pages.
      // Strict mode rejects unknown keywords. Type checks stay lax, because
      // page schemas often omit `type: 'object'` next to `properties`.
      // Formats are not validated, as the bundle includes no format plugin.
      const ajvInstance = new ajv({
        strict: true,
        strictTypes: false,
        validateFormats: false,
      });
      // Reject async schemas so `validate(params)` always returns a boolean
      // rather than a truthy Promise.
      ajvInstance.removeKeyword('$async');
      // Marks parameters that take a DOM element (see McpPage).
      ajvInstance.addKeyword({keyword: 'x-mcp-type', schemaType: 'string'});
      // This also rejects a schema that is not an object or boolean, and a
      // `$schema` that is not a string.
      if (!ajvInstance.validate(DRAFT_07_META_SCHEMA, tool.inputSchema)) {
        throw new Error(
          `Invalid input schema for tool ${toolName}: ${ajvInstance.errorsText()}`,
        );
      }
      const schemaVersion = tool.inputSchema.$schema;
      if (
        schemaVersion !== undefined &&
        schemaVersion.replace(/#$/, '') !== DRAFT_07_META_SCHEMA
      ) {
        throw new Error(
          `Invalid input schema for tool ${toolName}: unsupported $schema ${schemaVersion}`,
        );
      }
      let validate;
      try {
        validate = ajvInstance.compile(tool.inputSchema);
      } catch (error) {
        throw new Error(
          `Invalid input schema for tool ${toolName}: ${error.message}`,
        );
      }
      const valid = validate(params);
      if (valid !== true) {
        throw new Error(
          `Invalid parameters for tool ${toolName}: ${ajvInstance.errorsText(validate.errors)}`,
        );
      }

      await request.page.executeThirdPartyDeveloperTool(
        toolName,
        params,
        response,
        {signal: request.signal},
      );
    },
  }),
);
