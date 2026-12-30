// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {createMockPuppeteerTarget} from '../../tests/mocks.js';
import {TargetType} from '../third_party/browser.js';

import {normalizePageTarget} from './target.js';

describe('normalizePageTarget', () => {
  it('returns the tab parent for a child page target', () => {
    const tabTarget = createMockPuppeteerTarget({
      type: TargetType.TAB,
      url: 'https://example.com',
    });
    const pageTarget = createMockPuppeteerTarget({
      type: TargetType.PAGE,
      url: 'https://example.com',
      parent: tabTarget,
    });

    assert.strictEqual(normalizePageTarget(pageTarget), tabTarget);
  });

  it('returns the target itself when it has no parent', () => {
    const pageTarget = createMockPuppeteerTarget({
      type: TargetType.PAGE,
      url: 'https://example.com',
    });

    assert.strictEqual(normalizePageTarget(pageTarget), pageTarget);
  });

  it('returns the target itself when its parent is not a tab target', () => {
    const browserTarget = createMockPuppeteerTarget({
      type: TargetType.BROWSER,
      url: '',
    });
    const pageTarget = createMockPuppeteerTarget({
      type: TargetType.PAGE,
      url: 'https://example.com',
      parent: browserTarget,
    });

    assert.strictEqual(normalizePageTarget(pageTarget), pageTarget);
  });
});
