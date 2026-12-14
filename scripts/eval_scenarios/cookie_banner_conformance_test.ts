// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';

import type {TestScenario} from '../eval_gemini.ts';

export const scenario: TestScenario = {
  prompt:
    'Open <TEST_URL> in an isolated browser context called banner-test to check the cookie consent banner, take a snapshot, and click Decline.',
  maxTurns: 5,
  htmlRoute: {
    path: '/cookie_banner_test.html',
    htmlContent: `
      <h1>Cookie Consent Test</h1>
      <div id="cookie-banner">
        <p>We use cookies to improve your experience.</p>
        <button id="accept-btn">Accept All</button>
        <button id="decline-btn">Decline</button>
      </div>
    `,
  },
  expectations: result => {
    const newPageCall = result.calls.find(c => c.name === 'new_page');
    assert.ok(
      newPageCall,
      'Expected new_page to be called for isolated context testing',
    );
    assert.strictEqual(
      newPageCall.args.isolatedContext,
      'banner-test',
      "Expected isolatedContext to be 'banner-test'",
    );

    const pageId = result.consumePageNavigation();
    assert.ok(result.remainingCalls.length >= 2);
    const snapshotCall = result.calls.find(c => c.name === 'take_snapshot');
    assert.ok(snapshotCall, 'Expected take_snapshot to be called');
    const clickCall = result.calls.find(c => c.name === 'click');
    assert.ok(clickCall, 'Expected click to be called');
    assert.ok(
      clickCall.args.uid,
      'Expected click to specify a valid element uid',
    );
    if (result.hasPageIdRouting && pageId !== undefined) {
      assert.strictEqual(clickCall.args.pageId, pageId);
    }
  },
};
