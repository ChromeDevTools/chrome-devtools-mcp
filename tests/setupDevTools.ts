// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

/**
 * Prepares the polyfills and the DevTools frontend globals for tests.
 *
 * Import this module from each test file that uses DevTools code.
 * tests/utils.ts and tests/mocks.ts import it, so test files that import
 * them get it automatically.
 *
 * This module is not part of tests/setup.ts because it loads
 * src/third_party/browser.js, which takes about 0.5 s. Many test files do not
 * need it.
 */

import '../src/utils/polyfill.js';

import {overrideDevToolsGlobals} from '../src/devtools/DevtoolsUtils.js';

overrideDevToolsGlobals({
  loadResource: async () => '',
});
