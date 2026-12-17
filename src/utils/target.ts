// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {Target} from '../third_party/browser.js';

/**
 * Returns the `'tab'` parent target when `target` is a child target of a
 * browser tab (for example its primary `'page'` target), otherwise `target`
 * itself.
 */
export function normalizePageTarget(target: Target): Target {
  const parent = target.parent();
  return parent?.type() === 'tab' ? parent : target;
}
