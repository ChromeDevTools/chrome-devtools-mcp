// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {
  SerializedAXNode,
  Viewport,
  DevTools,
} from './third_party/browser.js';

export interface TextSnapshotNode extends SerializedAXNode {
  id: string;
  backendNodeId?: number;
  loaderId?: string;
  children: TextSnapshotNode[];
}

export interface GeolocationOptions {
  latitude: number;
  longitude: number;
}

export const FORCED_COLORS_VALUES = ['active', 'none'] as const;
export type ForcedColors = (typeof FORCED_COLORS_VALUES)[number];

export const PREFERS_CONTRAST_VALUES = [
  'more',
  'less',
  'custom',
  'no-preference',
] as const;
export type PrefersContrast = (typeof PREFERS_CONTRAST_VALUES)[number];

export const PREFERS_REDUCED_MOTION_VALUES = [
  'reduce',
  'no-preference',
] as const;
export type PrefersReducedMotion =
  (typeof PREFERS_REDUCED_MOTION_VALUES)[number];

export interface EmulationSettings {
  networkConditions?: string;
  cpuThrottlingRate?: number;
  geolocation?: GeolocationOptions;
  userAgent?: string;
  colorScheme?: 'dark' | 'light';
  forcedColors?: ForcedColors;
  prefersContrast?: PrefersContrast;
  prefersReducedMotion?: PrefersReducedMotion;
  viewport?: Viewport;
  extraHttpHeaders?: Record<string, string>;
}

export type Logger = ((...args: unknown[]) => void) | undefined;

export interface PaginationOptions {
  pageSize?: number;
  pageIdx?: number;
}

export type CD4ACommentThread = DevTools.CD4ABridge.CommentThread;
export type CD4ARevealTarget = DevTools.CD4ABridge.RevealTarget;
export type CD4AGetCommentThreadsOptions = NonNullable<
  Parameters<DevTools.CD4ABridge.CD4ABridge['getCommentThreads']>[0]
>;

export enum CD4ABridgeEvents {
  COMMENT_THREADS_CHANGED = 'CommentThreadsChanged',
}

/**
 * Functions evaluated in the DevTools page cannot reference `CD4ABridgeEvents`
 * at runtime, so they pass the string value instead.
 */
export type CD4ABridgeEventName = `${CD4ABridgeEvents}`;

export type CD4ABridge = Omit<
  DevTools.CD4ABridge.CD4ABridge,
  'addEventListener' | 'removeEventListener'
> & {
  addEventListener(event: CD4ABridgeEventName, listener: () => void): void;
  removeEventListener(event: CD4ABridgeEventName, listener: () => void): void;
};

export type CommentThread = CD4ACommentThread;
export type RevealTarget = CD4ARevealTarget;

declare global {
  interface Window {
    universe?: {
      cd4aBridge?: CD4ABridge | null;
    };
    // eslint-disable-next-line @typescript-eslint/naming-convention
    __onDevToolsCommentEvent?: () => void;
    // eslint-disable-next-line @typescript-eslint/naming-convention
    __onDevToolsCommentListener?: () => void;
  }
}
