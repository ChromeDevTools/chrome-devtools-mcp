// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

export function createIdGenerator(): () => number {
  let i = 1;
  return (): number => {
    if (i === Number.MAX_SAFE_INTEGER) {
      i = 0;
    }
    return i++;
  };
}

export const stableIdSymbol: unique symbol = Symbol('stableIdSymbol');

export type WithSymbolId<T> = T & {
  [stableIdSymbol]?: number;
};
