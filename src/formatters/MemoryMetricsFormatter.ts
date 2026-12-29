// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {MemoryMetrics} from '../tools/ToolDefinition.js';

const METRIC_KEYS: ReadonlyArray<keyof MemoryMetrics> = [
  'JSHeapUsedSize',
  'JSHeapTotalSize',
  'Nodes',
  'JSEventListeners',
  'Documents',
  'Frames',
];

export class MemoryMetricsFormatter {
  readonly #metrics: MemoryMetrics;

  constructor(metrics: MemoryMetrics) {
    this.#metrics = metrics;
  }

  toJSON(): MemoryMetrics {
    const result: MemoryMetrics = {};
    for (const key of METRIC_KEYS) {
      const value = this.#metrics[key];
      if (value !== undefined) {
        result[key] = value;
      }
    }
    return result;
  }

  toString(): string {
    const data = this.toJSON();
    const lines = ['## Memory Metrics'];
    for (const key of METRIC_KEYS) {
      const value = data[key];
      if (value !== undefined) {
        const formatted = key.endsWith('Size')
          ? `${(value / (1024 * 1024)).toFixed(2)} MiB (${value} bytes)`
          : String(value);
        lines.push(`- ${key}: ${formatted}`);
      }
    }
    return lines.join('\n');
  }
}
