// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {validateExpression} from './LogpointManager.js';
import {parseLogpoint} from './utils/logpoint.js';

describe('parseLogpoint', () => {
  it('parses locations with ports, columns and expressions', () => {
    assert.deepStrictEqual(
      parseLogpoint(`http://127.0.0.1:16552/app.js:2 'greeting for', name`),
      {
        url: 'http://127.0.0.1:16552/app.js',
        lineNumber: 2,
        expression: `'greeting for', name`,
      },
    );
    assert.deepStrictEqual(parseLogpoint('src/app.ts:42:7 cart.total'), {
      url: 'src/app.ts',
      lineNumber: 42,
      columnNumber: 7,
      expression: 'cart.total',
    });
  });

  it('rejects a missing location or 0-based numbers', () => {
    assert.throws(() => parseLogpoint('src/app.ts cart.total'), /format/);
    assert.throws(() => parseLogpoint('src/app.ts:0 x'), /1-based/);
    assert.throws(() => parseLogpoint('src/app.ts:4:0 x'), /1-based/);
  });
});

describe('validateExpression', () => {
  it('accepts console.log style arguments and rejects syntax errors', () => {
    assert.doesNotThrow(() => validateExpression(`'total:', cart.total`));
    assert.throws(
      () => validateExpression(`'unbalanced', (`),
      /does not compile/,
    );
  });
});
