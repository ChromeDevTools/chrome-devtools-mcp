// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {YargsOptions} from '../third_party/index.js';
import {validateUrlPatterns} from '../utils/url.js';

import type {McpOptionsFor} from './category-options.js';

interface PuppeteerOption extends YargsOptions {
  reloadable?: boolean;
}

export interface PuppeteerArguments {
  viewport?: {width: number; height: number};
  acceptInsecureCerts: boolean;
  blockedUrlPattern?: string[];
  allowedUrlPattern?: string[];
  visualizeClicks: boolean;
}

export type PuppeteerOptions = McpOptionsFor<
  PuppeteerArguments,
  PuppeteerOption
>;

/**
 * Options that are applied through Puppeteer when launching or connecting to
 * the browser.
 */
export const puppeteerOptions: PuppeteerOptions = {
  viewport: {
    type: 'string',
    describe:
      'Initial viewport size for the Chrome instances started by the server. For example, `1280x720`. In headless mode, max size is 3840x2160px.',
    coerce: (
      arg: string | undefined,
    ): {width: number; height: number} | undefined => {
      if (arg === undefined) {
        return;
      }
      const parts = arg.split('x');
      const [width, height] = parts.map(Number);
      if (
        parts.length !== 2 ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0
      ) {
        throw new Error(
          'Invalid viewport. Expected format is `1280x720` with positive integer width and height.',
        );
      }
      return {
        width,
        height,
      };
    },
  },
  acceptInsecureCerts: {
    type: 'boolean',
    default: false,
    description: `If enabled, ignores errors relative to self-signed and expired certificates. Use with caution.`,
  },
  blockedUrlPattern: {
    type: 'array',
    string: true,
    reloadable: true,
    describe:
      "Restricts browser's network access by blocking specified URL patterns (uses https://urlpattern.spec.whatwg.org/). Silently detaches from targets with blocked URLs upon connection, and blocks runtime requests (including navigations and subresources); targets already open when patterns are updated via --watchConfig remain attached. Accepts an array of patterns. A pattern that uses a regexp group, a named group (`:name`), or a partial IPv4 wildcard (for example `(127\\.\\d+\\.\\d+\\.\\d+)`, `*://127.0.0.1::port/*`, or `*://127.0.0.*/*`) is rejected, because it is not enforced on redirects or subresources; use an exact value or a `*` wildcard instead. Patterns follow URL Pattern defaults: an omitted port matches only the scheme's default port (for example, `https://internal.corp/*` does not match `https://internal.corp:8443/`; use `https://internal.corp:*/*` to match any port), and the hostname must match exactly (a trailing-dot host such as `internal.corp.` is a different hostname).",
    coerce: (arg: string[] | undefined): string[] | undefined => {
      if (arg === undefined || arg.length === 0) {
        return undefined;
      }
      validateUrlPatterns(arg, '--blockedUrlPattern');
      return arg;
    },
  },
  allowedUrlPattern: {
    type: 'array',
    string: true,
    reloadable: true,
    describe:
      "Restricts browser's network access by allowing only specified URL patterns (uses https://urlpattern.spec.whatwg.org/). Requires Chrome 149+. Silently detaches from targets with unallowed URLs upon connection, and blocks runtime requests (including navigations and subresources); targets already open when patterns are updated via --watchConfig remain attached. Accepts an array of patterns. A pattern that uses a regexp group, a named group (`:name`), or a partial IPv4 wildcard (for example `(127\\.\\d+\\.\\d+\\.\\d+)`, `*://127.0.0.1::port/*`, or `*://127.0.0.*/*`) is rejected, because it is not enforced on redirects or subresources; use an exact value or a `*` wildcard instead. Patterns follow URL Pattern defaults: an omitted port matches only the scheme's default port (for example, `https://internal.corp/*` does not match `https://internal.corp:8443/`; use `https://internal.corp:*/*` to match any port), and the hostname must match exactly (a trailing-dot host such as `internal.corp.` is a different hostname).",
    coerce: (arg: string[] | undefined): string[] | undefined => {
      if (arg === undefined) {
        return undefined;
      }
      if (arg.length === 0) {
        throw new Error(
          'Invalid --allowedUrlPattern: at least one pattern is required.',
        );
      }
      validateUrlPatterns(arg, '--allowedUrlPattern');
      return arg;
    },
  },
  visualizeClicks: {
    type: 'boolean',
    default: false,
    reloadable: true,
    describe:
      'Shows a visual indicator on the page where clicks happen. Requires Chrome 157+.',
  },
};
