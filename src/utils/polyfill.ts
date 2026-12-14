// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {
  DisposableStack,
  AsyncDisposableStack,
  SuppressedError,
} from '../third_party/index.js';

globalThis.DisposableStack ??= DisposableStack;
globalThis.AsyncDisposableStack ??= AsyncDisposableStack;
// @ts-expect-error Type mismatch between puppeteer-core and node for SuppressedError.
globalThis.SuppressedError ??= SuppressedError;
