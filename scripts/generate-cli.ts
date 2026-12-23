// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

/**
 * Optional args that intentionally remain positional for backwards-compatible
 * CLI syntax. Every required arg is positional; every other optional arg is a
 * flag.
 */
const OPTIONAL_POSITIONAL_ARGS = new Set(['evaluate_script:function']);

interface CliOption {
  name: string;
  type: string;
  description: string;
  required: boolean;
  positional: boolean;
  minItems?: number;
  default?: unknown;
  enum?: unknown[];
  items?: {
    type: string;
    enum?: unknown[];
  };
}

interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  minItems?: number;
  default?: unknown;
  enum?: unknown[];
  items?: JsonSchema;
}

function schemaToCLIOptions(toolName: string, schema: JsonSchema): CliOption[] {
  if (!schema || !schema.properties) {
    return [];
  }
  const required = schema.required || [];
  const properties = schema.properties;
  return Object.entries(properties).map(([name, prop]) => {
    const isRequired = required.includes(name);
    const description = prop.description || '';
    if (typeof prop.type !== 'string') {
      throw new Error(
        `Property ${name} has a complex type not supported by CLI.`,
      );
    }
    const items =
      prop.type === 'array' && prop.items && typeof prop.items.type === 'string'
        ? {
            type: prop.items.type,
            enum: prop.items.enum,
          }
        : undefined;
    return {
      name,
      type: prop.type,
      description,
      required: isRequired,
      positional:
        isRequired || OPTIONAL_POSITIONAL_ARGS.has(`${toolName}:${name}`),
      minItems: prop.minItems,
      default: prop.default,
      enum: prop.enum,
      items,
    };
  });
}

async function generateCli() {
  const {values} = parseArgs({
    options: {
      'src-gen-dir': {type: 'string'},
      output: {type: 'string'},
    },
  });

  const srcGenDir = values['src-gen-dir']
    ? path.resolve(values['src-gen-dir'])
    : path.resolve(import.meta.dirname, '../../out/Default/gen/for_agents/src');
  const outputPath = values.output
    ? path.resolve(values.output)
    : path.resolve(srcGenDir, 'config/cli-options.ts');

  const importFromGen = (relPath: string) =>
    import(pathToFileURL(path.join(srcGenDir, relPath)).href);

  const [
    {categoryToFlagName},
    {ServerConfig},
    {zod},
    {labels, ToolCategory},
    {isSlimTool},
    {createTools, requiresHiddenFlag},
  ] = await Promise.all([
    importFromGen('config/category-options.js'),
    importFromGen('config/ServerConfig.js'),
    importFromGen('third_party/index.js'),
    importFromGen('tools/categories.js'),
    importFromGen('tools/ToolDefinition.js'),
    importFromGen('tools/tools.js'),
  ]);

  const cliDefaults = ServerConfig.applyDefaults(
    {viaCli: true},
    {suppressUsageStatisticsNotice: true},
  );
  const tools = createTools(cliDefaults);

  // Sort tools by name
  const sortedTools = tools
    .sort((a: {name: string}, b: {name: string}) =>
      a.name.localeCompare(b.name),
    )
    .filter(
      (tool: {
        name: string;
        annotations: {category?: unknown; conditions?: string[]};
      }) => {
        // Skipping slim tools and tools behind internal flags.
        if (isSlimTool(tool) || requiresHiddenFlag(tool)) {
          return false;
        }
        // Skipping fill_form because it is not relevant in shell scripts
        // and CLI does not handle array/JSON args well.
        if (tool.name === 'fill_form') {
          return false;
        }
        // Skipping wait_for because CLI does not handle array/JSON args well
        // and shell scripts have many mechanisms for waiting.
        if (tool.name === 'wait_for') {
          return false;
        }
        // Skipping get_tab_id as it is for internal integrations
        if (tool.name === 'get_tab_id') {
          return false;
        }
        // Skipping in_page tools as they are not launched yet
        if (tool.annotations.category === ToolCategory.IN_PAGE) {
          return false;
        }
        return true;
      },
    );

  const commands: Record<
    string,
    {description: string; category: string; args: Record<string, CliOption>}
  > = {};

  for (const tool of sortedTools) {
    const inputSchema = zod.toJSONSchema(zod.object(tool.schema), {
      io: 'input',
    }) as JsonSchema;
    const options = schemaToCLIOptions(tool.name, inputSchema);
    const args: Record<string, CliOption> = {};
    for (const opt of options) {
      args[opt.name] = opt;
    }

    const categoryEnum = tool.annotations.category;
    if (!categoryEnum) {
      throw new Error(`Tool ${tool.name} has no category.`);
    }
    const category = labels[categoryEnum as unknown as keyof typeof labels];
    if (!tool.description) {
      throw new Error(`Tool ${tool.name} is missing description`);
    }

    let description = tool.description;
    const requiredFlags: string[] = [];

    const categoryFlag = categoryToFlagName(categoryEnum);
    if (!cliDefaults[categoryFlag]) {
      requiredFlags.push(`--${categoryFlag}=true`);
    }

    const conditions = tool.annotations.conditions || [];
    for (const condition of conditions) {
      if (!cliDefaults[condition]) {
        requiredFlags.push(`--${condition}=true`);
      }
    }

    if (requiredFlags.length > 0) {
      description += ` (requires flag: ${requiredFlags.join(', ')})`;
    }

    commands[tool.name] = {
      description,
      category,
      args,
    };
  }

  const content = `// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

/**
 * @file
 * WARNING: This file is auto-generated at build time by scripts/generate-cli.ts.
 * Do not edit this file manually.
 */

export interface ArgDef {
  name: string;
  type: string;
  description: string;
  required: boolean;
  /** Whether the arg is a positional on the command line, otherwise a flag. */
  positional: boolean;
  /** Minimum number of items for array args, from JSON Schema minItems. */
  minItems?: number;
  default?: string | number | boolean;
  enum?: ReadonlyArray<string | number>;
  /** Element schema for array args, from JSON Schema items. */
  items?: {
    type: string;
    enum?: ReadonlyArray<string | number>;
  };
}
export type Commands = Record<
  string,
  {
    description: string;
    category: string;
    args: Record<string, ArgDef>;
  }
>;
export const commands: Commands = ${JSON.stringify(commands, null, 2)};
`;

  fs.mkdirSync(path.dirname(outputPath), {recursive: true});
  fs.writeFileSync(outputPath, content);
}

generateCli().catch(err => {
  console.error('Error during generation:', err);
  process.exit(1);
});
