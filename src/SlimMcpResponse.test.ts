// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {createMockMcpContext, createMockServerConfig} from '../tests/mocks.js';

import {SlimMcpResponse} from './SlimMcpResponse.js';

describe('SlimMcpResponse', () => {
  it('preserves response lines when there is no error', async () => {
    const response = new SlimMcpResponse(createMockServerConfig());
    response.appendResponseLine('Navigation complete');

    const {content} = await response.handle(createMockMcpContext());

    assert.strictEqual(content[0].type, 'text');
    assert.strictEqual(content[0].text, 'Navigation complete');
  });

  it('includes stored errors in the response text', async () => {
    const response = new SlimMcpResponse(createMockServerConfig());
    response.appendResponseLine('Navigation started');
    response.setError(new Error('Navigation failed'));

    const {content} = await response.handle(createMockMcpContext());

    assert.strictEqual(content[0].type, 'text');
    assert.strictEqual(
      content[0].text,
      'Navigation started\nError: Navigation failed',
    );
  });
});
