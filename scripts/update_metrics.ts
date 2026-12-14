// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import * as fs from 'node:fs';
import * as path from 'node:path';

import {mcpOptions} from '../../out/Default/gen/for_agents/src/config/mcp-options.js';
import {ServerConfig} from '../../out/Default/gen/for_agents/src/config/ServerConfig.js';
import {ErrorCode} from '../../out/Default/gen/for_agents/src/telemetry/errors.js';
import {
  getPossibleFlagMetrics,
  type FlagMetric,
} from '../../out/Default/gen/for_agents/src/telemetry/flagUtils.js';
import {
  applyToExisting,
  applyToExistingMetrics,
  generateToolMetrics,
  type ToolMetric,
} from '../../out/Default/gen/for_agents/src/telemetry/metricsRegistry.js';
import {createTools} from '../../out/Default/gen/for_agents/src/tools/tools.js';

export function haveUniqueNames(tools: Array<{name: string}>): boolean {
  const toolNames = tools.map(tool => tool.name);
  const toolNamesSet = new Set(toolNames);
  return toolNamesSet.size === toolNames.length;
}

function writeToolCallMetricsConfig() {
  const outputPath = path.resolve('src/telemetry/tool_call_metrics.json');

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Error: Directory ${dir} does not exist.`);
  }

  const allTools = createTools(
    ServerConfig.applyDefaults({}, {suppressUsageStatisticsNotice: true}),
  );

  if (!haveUniqueNames(allTools)) {
    throw new Error('Error: Duplicate tool names found.');
  }

  let existingMetrics: ToolMetric[] = [];
  if (fs.existsSync(outputPath)) {
    try {
      existingMetrics = JSON.parse(
        fs.readFileSync(outputPath, 'utf8'),
      ) as ToolMetric[];
    } catch {
      console.warn(
        `Warning: Failed to parse existing metrics from ${outputPath}. Starting fresh.`,
      );
    }
  }

  const newMetrics = generateToolMetrics(allTools);
  const mergedMetrics = applyToExistingMetrics(existingMetrics, newMetrics);

  fs.writeFileSync(outputPath, JSON.stringify(mergedMetrics, null, 2) + '\n');

  console.log(
    `Successfully wrote ${mergedMetrics.length} total tool metrics (including deprecated ones) to ${outputPath}`,
  );
}

function writeFlagUsageMetrics() {
  const outputPath = path.resolve('src/telemetry/flag_usage_metrics.json');

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Error: Directory ${dir} does not exist.`);
  }

  let existingMetrics: FlagMetric[] = [];
  if (fs.existsSync(outputPath)) {
    try {
      existingMetrics = JSON.parse(
        fs.readFileSync(outputPath, 'utf8'),
      ) as FlagMetric[];
    } catch {
      console.warn(
        `Warning: Failed to parse existing metrics from ${outputPath}. Starting fresh.`,
      );
    }
  }

  const newMetrics = getPossibleFlagMetrics(mcpOptions);
  const mergedMetrics = applyToExisting<FlagMetric>(
    existingMetrics,
    newMetrics,
  );

  fs.writeFileSync(outputPath, JSON.stringify(mergedMetrics, null, 2) + '\n');

  console.log(
    `Successfully wrote ${mergedMetrics.length} flag usage metrics to ${outputPath}`,
  );
}

function validateErrorCodes(): void {
  // The compiled JavaScript object has both forward and backward mappings of the enum,
  // for example: { '0': 'ERROR_CODE_UNSPECIFIED', 'ERROR_CODE_UNSPECIFIED': 0 }.
  // This filters out the numeric keys.
  const stringKeysOnly = Object.entries(ErrorCode).filter(([key]) =>
    isNaN(Number(key)),
  );

  let expectedIndex = 0;
  for (const [key, index] of stringKeysOnly) {
    if (index !== expectedIndex) {
      throw new Error(
        `Error: ErrorCode enums must be sequentially numbered from 0.`,
      );
    }
    if (/_\d/.test(key)) {
      throw new Error(
        `Error: ErrorCode enum ${key} is invalid. No numbers should be preceded with an underscore.`,
      );
    }
    expectedIndex++;
  }

  console.log(`Successfully validated ${expectedIndex} ErrorCode enums.`);
}

function main() {
  validateErrorCodes();
  writeToolCallMetricsConfig();
  writeFlagUsageMetrics();
}

main();
