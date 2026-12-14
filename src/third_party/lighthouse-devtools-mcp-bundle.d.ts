// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {Page} from 'puppeteer-core';

export type OutputMode = 'json' | 'html' | 'csv';

export interface ScreenEmulationSettings {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  disabled: boolean;
}

export interface Flags {
  output?: OutputMode | OutputMode[];
  maxWaitForLoad?: number;
  formFactor?: 'mobile' | 'desktop';
  screenEmulation?: Partial<ScreenEmulationSettings>;
  emulatedUserAgent?: string | boolean;
  onlyCategories?: string[] | null;
}

export interface AuditResult {
  id: string;
  title: string;
  description?: string;
  score: number | null;
  scoreDisplayMode?: string;
  displayValue?: string;
  details?: unknown;
}

export interface CategoryResult {
  id: string;
  title: string;
  score: number | null;
  auditRefs: Array<{id: string; weight?: number}>;
}

export interface Result {
  mainDocumentUrl?: string;
  finalDisplayedUrl: string;
  audits: Record<string, AuditResult>;
  categories: Record<string, CategoryResult>;
  runWarnings: string[];
  runtimeError?: {
    code: string;
    message: string;
  };
  timing: {
    total: number;
  };
}

export interface RunnerResult {
  lhr: Result;
  report: string | string[];
  artifacts: Record<string, unknown>;
}

export declare function snapshot(
  page: Page,
  options: {flags?: Flags},
): Promise<RunnerResult | undefined>;

export declare function navigation(
  page: Page,
  url: string,
  options: {flags?: Flags},
): Promise<RunnerResult | undefined>;

export declare function generateReport(lhr: Result, format: OutputMode): string;
