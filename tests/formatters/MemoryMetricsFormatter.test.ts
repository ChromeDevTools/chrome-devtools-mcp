// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {MemoryMetricsFormatter} from '../../src/formatters/MemoryMetricsFormatter.js';

describe('MemoryMetricsFormatter', () => {
  it('formats all memory metrics with MiB labels and returns structured JSON', () => {
    const formatter = new MemoryMetricsFormatter({
      JSHeapUsedSize: 10 * 1024 * 1024,
      JSHeapTotalSize: 20 * 1024 * 1024,
      Nodes: 150,
      JSEventListeners: 12,
      Documents: 2,
      Frames: 1,
    });

    assert.deepStrictEqual(formatter.toJSON(), {
      JSHeapUsedSize: 10 * 1024 * 1024,
      JSHeapTotalSize: 20 * 1024 * 1024,
      Nodes: 150,
      JSEventListeners: 12,
      Documents: 2,
      Frames: 1,
    });
    assert.strictEqual(
      formatter.toString(),
      [
        '## Memory Metrics',
        `- JSHeapUsedSize: 10.00 MiB (${10 * 1024 * 1024} bytes)`,
        `- JSHeapTotalSize: 20.00 MiB (${20 * 1024 * 1024} bytes)`,
        '- Nodes: 150',
        '- JSEventListeners: 12',
        '- Documents: 2',
        '- Frames: 1',
      ].join('\n'),
    );
  });

  it('omits undefined metrics from both JSON and text output', () => {
    const formatter = new MemoryMetricsFormatter({
      JSHeapUsedSize: 1024 * 1024,
      Nodes: 10,
    });

    assert.deepStrictEqual(formatter.toJSON(), {
      JSHeapUsedSize: 1024 * 1024,
      Nodes: 10,
    });
    assert.strictEqual(
      formatter.toString(),
      [
        '## Memory Metrics',
        `- JSHeapUsedSize: 1.00 MiB (${1024 * 1024} bytes)`,
        '- Nodes: 10',
      ].join('\n'),
    );
  });
});
