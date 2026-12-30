// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockParsedArguments,
} from '../../tests/mocks.js';

import {getConsoleMessage, listConsoleMessages} from './console.js';

describe('console', () => {
  describe('list_console_messages', () => {
    it('exposes serviceWorkerId only with categoryExtensions', () => {
      assert.ok(
        'serviceWorkerId' in
          listConsoleMessages(
            createMockParsedArguments({categoryExtensions: true}),
          ).schema,
      );
      assert.ok(
        !(
          'serviceWorkerId' in
          listConsoleMessages(createMockParsedArguments()).schema
        ),
      );
    });

    it('describes the default preserved navigation history', () => {
      const tool = listConsoleMessages(createMockParsedArguments());
      assert.strictEqual(
        tool.schema.includePreservedMessages.description,
        'Set to true to return the preserved messages over the last 3 navigations.',
      );
    });

    it('describes preserved messages using maxNavigationSaved', () => {
      const tool = listConsoleMessages(
        createMockParsedArguments({maxNavigationSaved: 5}),
      );
      assert.strictEqual(
        tool.schema.includePreservedMessages.description,
        'Set to true to return the preserved messages over the last 5 navigations.',
      );
    });
  });

  describe('get_console_message', () => {
    it('forwards serviceWorkerId', async () => {
      const {page, context, response, args} = createHandlerMocks({
        categoryExtensions: true,
      });

      await getConsoleMessage(args).handler(
        {params: {msgid: 2, serviceWorkerId: 'sw-1'}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(response.attachConsoleMessage, 2, {
        serviceWorkerId: 'sw-1',
      });
    });

    it('exposes serviceWorkerId only with categoryExtensions', () => {
      assert.ok(
        'serviceWorkerId' in
          getConsoleMessage(
            createMockParsedArguments({categoryExtensions: true}),
          ).schema,
      );
      assert.ok(
        !(
          'serviceWorkerId' in
          getConsoleMessage(createMockParsedArguments()).schema
        ),
      );
    });
  });
});
