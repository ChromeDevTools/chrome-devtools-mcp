// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Export all Zod types, but only the runtime values used in this repository so
// that bundlers tree-shake unused exports (such as the 64 locale tables).
export type * from 'zod';
export {
  array,
  boolean,
  coerce,
  enum,
  NEVER,
  number,
  object,
  record,
  string,
  toJSONSchema,
  unknown,
  url,
  ZodError,
} from 'zod';
