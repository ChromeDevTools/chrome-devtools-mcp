// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';

import type {TestScenario} from '../eval_gemini.ts';

export const scenario: TestScenario = {
  prompt: 'Emulate offline network conditions.',
  maxTurns: 2,
  expectations: result => {
    assert.ok(result.remainingCalls.length >= 1);
    result.assertNextCall('list_pages');
    result.assertNextCall('emulate', {
      networkConditions: 'Offline',
      pageId: result.hasPageIdRouting ? 1 : undefined,
    });
  },
};
