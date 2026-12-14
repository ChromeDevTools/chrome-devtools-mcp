// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import crypto from 'node:crypto';
import {describe, it, after, before} from 'node:test';

import {runCli, startCli, stopDaemonForCleanup} from '../utils.js';

describe('chrome-devtools values starting with a hyphen', () => {
  const fillCases: Array<{value: string[]; expected: string}> = [
    {value: ['-'], expected: '-'},
    {value: ['-5'], expected: '-5'},
    {value: ['-1e5'], expected: '-1e5'},
    {value: ['a-b'], expected: 'a-b'},
    {value: ['--weird'], expected: '--weird'},
    {value: ['- item'], expected: '- item'},
    {value: ['-abc'], expected: '-abc'},
    {value: ['--', '--weird'], expected: '--weird'},
  ];

  let sessionId: string;
  let textareaUids: string[];

  // Start one daemon for the whole suite. Starting a daemon and Chrome per
  // test makes the file exceed the test timeout on slow machines. The page
  // has one textarea per fill case, so the fill cases do not share state.
  before(async () => {
    sessionId = crypto.randomUUID();

    const startResult = await startCli(sessionId);
    assert.strictEqual(
      startResult.status,
      0,
      `start command failed: ${startResult.stderr}`,
    );

    const textareas = fillCases
      .map((_, index) => `<textarea id="t${index}">x</textarea>`)
      .join('');
    const navigateResult = await runCli(
      ['navigate_page', '1', '--url', `data:text/html,${textareas}`],
      sessionId,
    );
    assert.strictEqual(
      navigateResult.status,
      0,
      `navigate_page command failed: ${navigateResult.stderr}`,
    );

    const snapshotResult = await runCli(['take_snapshot', '1'], sessionId);
    assert.strictEqual(
      snapshotResult.status,
      0,
      `take_snapshot command failed: ${snapshotResult.stderr}`,
    );
    textareaUids = Array.from(
      snapshotResult.stdout.matchAll(/uid=(\S+) textbox/g),
      match => match[1],
    );
    assert.strictEqual(
      textareaUids.length,
      fillCases.length,
      'textarea uids not found in snapshot: ' + snapshotResult.stdout,
    );
  });

  after(async () => {
    await stopDaemonForCleanup(sessionId);
  });

  async function readTextareaValue(index: number): Promise<string> {
    const result = await runCli(
      [
        'evaluate_script',
        `() => document.getElementById("t${index}").value`,
        '--pageId',
        '1',
      ],
      sessionId,
    );
    assert.strictEqual(
      result.status,
      0,
      `evaluate_script command failed: ${result.stderr}`,
    );
    const match = result.stdout.match(/"(.*)"/);
    assert.ok(match, 'unexpected evaluate_script output: ' + result.stdout);
    return JSON.parse(`"${match[1]}"`);
  }

  // Each fill case uses its own textarea, so the cases run in parallel. The
  // daemon still runs one tool call at a time.
  describe('fill', {concurrency: true}, () => {
    for (const [index, {value, expected}] of fillCases.entries()) {
      it(`fill passes ${JSON.stringify(value.join(' '))} through`, async () => {
        const args = ['fill', '1', textareaUids[index], ...value];
        const result = await runCli(args, sessionId);
        assert.strictEqual(
          result.status,
          0,
          `${args.join(' ')} failed: ${result.stderr}`,
        );
        assert.strictEqual(await readTextareaValue(index), expected);
      });
    }
  });

  it('type_text passes a lone hyphen through', async () => {
    const result = await runCli(['type_text', '1', '-'], sessionId);
    assert.strictEqual(
      result.status,
      0,
      `type_text command failed: ${result.stderr}`,
    );
    assert.match(result.stdout, /Typed text "-"/);
  });

  it('press_key passes a lone hyphen through', async () => {
    const result = await runCli(['press_key', '1', '-'], sessionId);
    assert.strictEqual(
      result.status,
      0,
      `press_key command failed: ${result.stderr}`,
    );
    assert.match(result.stdout, /Successfully pressed key: -/);
  });

  it('emulate accepts a geolocation with a negative latitude', async () => {
    const result = await runCli(
      ['emulate', '1', '--geolocation', '-33.86,151.2'],
      sessionId,
    );
    assert.strictEqual(
      result.status,
      0,
      `emulate command failed: ${result.stderr}`,
    );
    assert.match(
      result.stdout,
      /Emulating geolocation: latitude=-33\.86, longitude=151\.2/,
    );
  });

  it('rejects unknown flags that are not preceded by --', async () => {
    const result = await runCli(
      ['fill', '1', 'x', 'x', '--pageid', '2'],
      sessionId,
    );
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /Unknown arguments?: .*pageid/);
  });
});
