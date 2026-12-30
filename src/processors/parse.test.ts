// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import '../../tests/setupDevTools.js';

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {loadTraceAsBuffer} from '../../tests/trace-processing/fixtures/load.js';
import {DevTools} from '../third_party/browser.js';

import {
  getCustomTrackOutput,
  getTraceSummary,
  parseRawTraceBuffer,
  type TraceResult,
} from './PerformanceTrace.js';

describe('Trace parsing', () => {
  it('creates an isolated model instance for each parsed trace', async () => {
    const createModelSpy = sinon.spy(
      DevTools.TraceEngine.TraceModel.Model,
      'createWithAllHandlers',
    );
    const rawData = loadTraceAsBuffer('basic-trace.json.gz');

    const result1 = await parseRawTraceBuffer(rawData);
    const result2 = await parseRawTraceBuffer(rawData);

    if ('error' in result1) {
      assert.fail(`Unexpected parse failure on first trace: ${result1.error}`);
    }
    if ('error' in result2) {
      assert.fail(`Unexpected parse failure on second trace: ${result2.error}`);
    }

    sinon.assert.calledTwice(createModelSpy);
    const firstModel = createModelSpy.firstCall.returnValue;
    const secondModel = createModelSpy.secondCall.returnValue;
    assert.notStrictEqual(firstModel, secondModel);
    // Verify that each model instance retains only its own trace. If the model
    // were shared, subsequent parses would accumulate in `#traces` and increase size.
    assert.strictEqual(firstModel.size(), 1);
    assert.strictEqual(secondModel.size(), 1);
  });

  it('can parse a Uint8Array from Tracing.stop()', async () => {
    const rawData = loadTraceAsBuffer('basic-trace.json.gz');
    const result = await parseRawTraceBuffer(rawData);
    if ('error' in result) {
      assert.fail(`Unexpected parse failure: ${result.error}`);
    }
    assert.ok(result.parsedTrace);
    assert.ok(result.insights);
  });

  it('can format results of a trace', async t => {
    const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
    const result = await parseRawTraceBuffer(rawData);
    if ('error' in result) {
      assert.fail(`Unexpected parse failure: ${result.error}`);
    }
    assert.ok(result.parsedTrace);
    assert.ok(result.insights);

    const output = getTraceSummary(result);
    assert.ok(
      !output.includes('## Details on call tree & network request formats:'),
    );
    t.assert.snapshot(output);
  });

  it('will return a message if there is an error', async () => {
    const result = await parseRawTraceBuffer(undefined);
    assert.deepEqual(result, {
      error: 'No buffer was provided.',
    });
  });

  it('does not clobber file metadata with undefined caller properties', async () => {
    const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
    // The caller passes explicit undefined for networkThrottling (matching production behavior when conditions are null).
    const result = await parseRawTraceBuffer(rawData, {
      cpuThrottling: undefined,
      networkThrottling: undefined,
    });
    if ('error' in result) {
      assert.fail(`Unexpected parse failure: ${result.error}`);
    }
    const summary = getTraceSummary(result);
    // Verify that throttling from file metadata is preserved rather than reverting to 'none'.
    assert.ok(summary.includes('CPU throttling: 1x'));
    assert.ok(summary.includes('Network throttling: No throttling'));
  });

  it('overrides file metadata when caller specifies defined throttling options', async () => {
    const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
    // The caller passes explicit defined overrides.
    const result = await parseRawTraceBuffer(rawData, {
      cpuThrottling: 4,
      networkThrottling: 'Slow 3G',
    });
    if ('error' in result) {
      assert.fail(`Unexpected parse failure: ${result.error}`);
    }
    const summary = getTraceSummary(result);
    // Verify that caller-specified throttling overrides file metadata.
    assert.ok(summary.includes('CPU throttling: 4x'));
    assert.ok(summary.includes('Network throttling: Slow 3G'));
  });

  async function parseSyntheticCustomTrackTrace(
    entries: Array<{
      name: string;
      ts: number;
      dur: number;
      track: string;
      trackGroup?: string;
      devtools?: Record<string, unknown>;
    }>,
  ): Promise<TraceResult> {
    const events: unknown[] = [
      {
        cat: 'disabled-by-default-devtools.timeline',
        name: 'TracingStartedInBrowser',
        ph: 'I',
        pid: 1,
        tid: 1,
        ts: 1_000_000,
        args: {
          data: {
            frameTreeNodeId: 1,
            persistentIds: true,
            frames: [
              {
                frame: 'FRAME_1',
                name: '',
                processId: 2,
                url: 'https://example.com/',
                isOutermostMainFrame: true,
                isInPrimaryMainFrame: true,
              },
            ],
          },
        },
      },
      {
        cat: '__metadata',
        name: 'thread_name',
        ph: 'M',
        pid: 2,
        tid: 2,
        ts: 0,
        args: {name: 'CrRendererMain'},
      },
      {
        cat: 'toplevel',
        name: 'RunTask',
        ph: 'X',
        pid: 2,
        tid: 2,
        ts: 1_000_000,
        dur: 5_000,
        args: {},
      },
      ...entries.map(entry => ({
        cat: 'devtools.timeline',
        name: 'TimeStamp',
        ph: 'I',
        pid: 2,
        tid: 2,
        ts: entry.ts,
        args: {
          data: {
            message: entry.name,
            start: entry.ts,
            end: entry.ts + entry.dur,
            track: entry.track,
            trackGroup: entry.trackGroup,
            ...(entry.devtools !== undefined
              ? {devtools: JSON.stringify(entry.devtools)}
              : {}),
          },
        },
      })),
    ];
    const buffer = new TextEncoder().encode(JSON.stringify(events));
    const result = await parseRawTraceBuffer(buffer);
    if ('error' in result) {
      assert.fail(`Unexpected synthetic trace parse failure: ${result.error}`);
    }
    return result;
  }

  it('includes custom track entry counts in trace summary', async () => {
    const trace = await parseSyntheticCustomTrackTrace([
      {
        name: 'Render',
        ts: 1_001_000,
        dur: 500,
        trackGroup: 'Wiz',
        track: 'Runtime',
      },
      {
        name: 'Hydrate',
        ts: 1_002_000,
        dur: 800,
        trackGroup: 'Wiz',
        track: 'Runtime',
      },
    ]);

    const summary = getTraceSummary(trace);
    assert.ok(summary.includes('Track: Runtime (2 entries)'));
  });

  it('returns an error when custom tracks are absent from the trace', async () => {
    const rawData = loadTraceAsBuffer('basic-trace.json.gz');
    const result = await parseRawTraceBuffer(rawData);
    if ('error' in result) {
      assert.fail(`Unexpected parse failure: ${result.error}`);
    }

    const output = getCustomTrackOutput(result, {trackName: 'Runtime'});
    assert.deepStrictEqual(output, {
      error: 'No custom tracks were recorded in this trace.',
    });
  });

  it('returns an error when custom track bounds are disjoint from trace bounds', async () => {
    const trace = await parseSyntheticCustomTrackTrace([
      {
        name: 'Render',
        ts: 1_001_000,
        dur: 500,
        trackGroup: 'Wiz',
        track: 'Runtime',
      },
    ]);

    const output = getCustomTrackOutput(trace, {
      trackName: 'Runtime',
      min: 0,
      max: 500,
    });
    if (!('error' in output)) {
      assert.fail(`Expected error output, got: ${output.output}`);
    }
    assert.ok(output.error.includes('absolute trace-clock microseconds'));
    assert.ok(
      output.error.includes('Trace bounds: {min: 1000000µs, max: 1005000µs}'),
    );
  });

  it('paginates custom track entries and preserves userDetail without eventKey', async () => {
    const trace = await parseSyntheticCustomTrackTrace([
      {
        name: 'Op1',
        ts: 1_001_000,
        dur: 400,
        trackGroup: 'Wiz',
        track: 'Runtime',
        devtools: {Operation: 'first'},
      },
      {
        name: 'Op2',
        ts: 1_002_000,
        dur: 600,
        trackGroup: 'Wiz',
        track: 'Runtime',
        devtools: {Operation: 'second'},
      },
      {
        name: 'Op3',
        ts: 1_003_000,
        dur: 900,
        trackGroup: 'Wiz',
        track: 'Runtime',
        devtools: {Operation: 'third'},
      },
    ]);

    const result = getCustomTrackOutput(trace, {
      trackGroup: 'Wiz',
      trackName: 'Runtime',
      pageSize: 2,
      pageIdx: 1,
    });
    if ('error' in result) {
      assert.fail(`Unexpected custom track error: ${result.error}`);
    }
    assert.ok(result.output.includes('Showing entries 3–3 of 3.'));
    assert.ok(result.output.includes('Operation: "third"'));
    assert.ok(!result.output.includes('eventKey:'));
    assert.ok(result.output.includes('ts: 1003000'));
  });
});
