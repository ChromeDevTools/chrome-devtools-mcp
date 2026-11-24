/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {
  DEVTOOLS_ISSUE_TO_MWG_GUIDES,
  formatMwgRampSection,
  getMwgGuidesForDevToolsIssue,
  getMwgGuidesForLighthouseAudit,
  LIGHTHOUSE_AUDIT_TO_MWG_GUIDES,
} from '../../src/utils/mwgMapping.js';

describe('mwgMapping', () => {
  describe('mapping tables', () => {
    it('exports non-empty LIGHTHOUSE_AUDIT_TO_MWG_GUIDES with 1 valid guide ID per entry', () => {
      const entries = Object.entries(LIGHTHOUSE_AUDIT_TO_MWG_GUIDES);
      assert.ok(entries.length > 0);
      for (const [auditId, guides] of entries) {
        assert.ok(auditId.length > 0);
        assert.strictEqual(
          guides.length,
          1,
          `Expected 1 guide for ${auditId}, got ${guides.length}`,
        );
        for (const guideId of guides) {
          assert.match(guideId, /^[a-z0-9-]+$/);
          assert.notStrictEqual(guideId, 'mitigate-dom-xss-trusted-types');
          assert.notStrictEqual(guideId, 'ensure-sufficient-color-contrast');
        }
      }
    });

    it('exports non-empty DEVTOOLS_ISSUE_TO_MWG_GUIDES with 1 valid guide ID per entry', () => {
      const entries = Object.entries(DEVTOOLS_ISSUE_TO_MWG_GUIDES);
      assert.ok(entries.length > 0);
      assert.strictEqual(
        Object.hasOwn(
          DEVTOOLS_ISSUE_TO_MWG_GUIDES,
          'ConnectionAllowlistInvalidHeader.md',
        ),
        false,
      );
      for (const [issueFile, guides] of entries) {
        assert.ok(issueFile.endsWith('.md'));
        assert.strictEqual(
          guides.length,
          1,
          `Expected 1 guide for ${issueFile}, got ${guides.length}`,
        );
        for (const guideId of guides) {
          assert.match(guideId, /^[a-z0-9-]+$/);
          assert.notStrictEqual(guideId, 'mitigate-dom-xss-trusted-types');
          assert.notStrictEqual(guideId, 'ensure-sufficient-color-contrast');
        }
      }
    });
  });

  describe('getMwgGuidesForLighthouseAudit', () => {
    it('returns matching guides for known Lighthouse audits', () => {
      assert.deepStrictEqual(getMwgGuidesForLighthouseAudit('color-contrast'), [
        'color',
      ]);
      assert.deepStrictEqual(
        getMwgGuidesForLighthouseAudit('trusted-types-xss'),
        ['trusted-types'],
      );
    });

    it('returns empty array for unknown, denylisted, or empty audit IDs', () => {
      assert.deepStrictEqual(
        getMwgGuidesForLighthouseAudit('unknown-audit-id'),
        [],
      );
      assert.deepStrictEqual(
        getMwgGuidesForLighthouseAudit('deprecations'),
        [],
      );
      assert.deepStrictEqual(getMwgGuidesForLighthouseAudit(''), []);
    });
  });

  describe('getMwgGuidesForDevToolsIssue', () => {
    it('returns matching guides for known DevTools issue description files', () => {
      assert.deepStrictEqual(
        getMwgGuidesForDevToolsIssue('cspTrustedTypesPolicyViolation.md'),
        ['trusted-types'],
      );
      assert.deepStrictEqual(
        getMwgGuidesForDevToolsIssue('cspTrustedTypesSinkViolation.md'),
        ['trusted-types'],
      );
      assert.deepStrictEqual(
        getMwgGuidesForDevToolsIssue('LowTextContrast.md'),
        ['color'],
      );
      assert.deepStrictEqual(
        getMwgGuidesForDevToolsIssue(
          'corsLocalNetworkAccessPermissionDenied.md',
        ),
        ['local-network-access'],
      );
    });

    it('returns empty array for undefined, denylisted, or unknown description files', () => {
      assert.deepStrictEqual(getMwgGuidesForDevToolsIssue(undefined), []);
      assert.deepStrictEqual(getMwgGuidesForDevToolsIssue('unknown.md'), []);
      assert.deepStrictEqual(
        getMwgGuidesForDevToolsIssue('CompatibilityModeQuirks.md'),
        [],
      );
    });
  });

  describe('formatMwgRampSection', () => {
    it('returns empty string when given no guide IDs', () => {
      assert.strictEqual(formatMwgRampSection([]), '');
    });

    it('deduplicates guide IDs while preserving order and formats the skill-first ramp line', () => {
      const output = formatMwgRampSection(['guide-a', 'guide-b', 'guide-a']);
      assert.strictEqual(
        output,
        'Modern Web Guidance: retrieve `guide-a,guide-b` via the modern-web-guidance skill or `npx -y modern-web-guidance@latest retrieve guide-a,guide-b`',
      );
    });
  });
});
