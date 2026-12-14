// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

export interface ScenarioArgs {
  targetUrl: string;
  outputDir: string;
  [key: string]: unknown;
}

export interface ToolCallContext {
  results: unknown[];
}

export type ToolArguments =
  | Record<string, unknown>
  | ((
      context: ToolCallContext,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>);

export interface ToolCall {
  name: string;
  arguments?: ToolArguments;
}

export interface ScenarioIterations {
  iterations?: number;
  warmupIterations?: number;
}

export interface ProfileScenario {
  name?: string;
  description?: string;
  getNumIterations?: () => ScenarioIterations;
  get: (args: ScenarioArgs) => ToolCall[] | Promise<ToolCall[]>;
}
