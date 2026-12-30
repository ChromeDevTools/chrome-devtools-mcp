// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {createMockCDPSession} from '../../tests/mocks.js';
import type {DevTools, Protocol} from '../third_party/browser.js';

import {SymbolizedError} from './DevtoolsUtils.js';

describe('SymbolizedError', () => {
  function exceptionDetails(
    overrides: Partial<Protocol.Runtime.ExceptionDetails> = {},
  ): Protocol.Runtime.ExceptionDetails {
    return {
      exceptionId: 1,
      text: 'Uncaught',
      lineNumber: 0,
      columnNumber: 0,
      ...overrides,
    };
  }

  describe('fromDetails', () => {
    it('builds a raw stack trace when there is no DevTools universe', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          stackTrace: {
            callFrames: [
              {
                functionName: 'throwIt',
                scriptId: '1',
                url: 'chrome-extension://ext/background.js',
                lineNumber: 4,
                columnNumber: 10,
              },
            ],
            parent: {
              description: 'setTimeout',
              callFrames: [
                {
                  functionName: '',
                  scriptId: '1',
                  url: 'chrome-extension://ext/background.js',
                  lineNumber: 1,
                  columnNumber: 2,
                },
              ],
            },
          },
        }),
        targetId: 'ext',
        session: createMockCDPSession(),
        includeStackAndCause: true,
      });

      assert.deepStrictEqual(error.stackTrace, {
        syncFragment: {
          frames: [
            {
              url: 'chrome-extension://ext/background.js',
              name: 'throwIt',
              line: 4,
              column: 10,
            },
          ],
        },
        asyncFragments: [
          {
            description: 'setTimeout',
            frames: [
              {
                url: 'chrome-extension://ext/background.js',
                name: undefined,
                line: 1,
                column: 2,
              },
            ],
          },
        ],
      });
    });

    it('extracts the message from the exception description', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description:
              'Error: Something went wrong\n    at foo (http://example.com/app.js:10:15)\n    at http://example.com/app.js:20:3',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Uncaught Error: Something went wrong');
      assert.strictEqual(error.stackTrace, undefined);
      assert.strictEqual(error.cause, undefined);
    });

    it('includes the reason of an unhandled promise rejection', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          text: 'Uncaught (in promise)',
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description:
              'Error: reason-A\n    at http://example.com/app.js:4:16',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(
        error.message,
        'Uncaught (in promise) Error: reason-A',
      );
    });

    it('includes a primitive rejection reason', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          text: 'Uncaught (in promise)',
          exception: {type: 'string', value: 'reason-B'},
        }),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Uncaught (in promise) reason-B');
    });

    it('keeps the full description when it has no stack frames', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description: 'Error: no frames here',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Uncaught Error: no frames here');
    });

    it('keeps multi-line messages up to the first stack frame', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description:
              'Error: first line\nsecond line\n    at foo (http://example.com/app.js:1:1)',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(
        error.message,
        'Uncaught Error: first line\nsecond line',
      );
    });

    it('uses the value of a thrown primitive as the exception message', async () => {
      // A thrown primitive (e.g. `throw 'oops'`) has no description.
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          exception: {
            type: 'string',
            value: 'oops',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Uncaught oops');
    });

    it('uses the details text verbatim when there is no exception object', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails(),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Uncaught');
    });

    it('uses the details text verbatim when it is not "Uncaught"', async () => {
      // Runtime.getExceptionDetails puts the Error.message into `text`.
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          text: 'Error: boom',
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description: 'Error: a different description',
          },
        }),
        targetId: '',
      });

      assert.strictEqual(error.message, 'Error: boom');
    });

    it('ignores url, line, column and raw stack trace for the message', async () => {
      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          scriptId: '42',
          url: 'http://example.com/app.js',
          lineNumber: 42,
          columnNumber: 7,
          stackTrace: {
            callFrames: [
              {
                functionName: 'foo',
                scriptId: '42',
                url: 'http://example.com/app.js',
                lineNumber: 42,
                columnNumber: 7,
              },
            ],
          },
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description:
              'Error: with locations\n    at foo (http://example.com/app.js:43:8)',
          },
        }),
        targetId: '',
        includeStackAndCause: true,
      });

      assert.strictEqual(error.message, 'Uncaught Error: with locations');
      // Without a DevTools universe the raw stack trace cannot be resolved.
      assert.strictEqual(error.stackTrace, undefined);
    });

    it('retains the resolved stack trace and cause provided for testing', async () => {
      const stackTrace = {} as DevTools.StackTrace.StackTrace.StackTrace;
      const cause = SymbolizedError.createForTesting('cause message');

      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({
          exception: {
            type: 'object',
            subtype: 'error',
            className: 'Error',
            description: 'Error: effect',
          },
        }),
        targetId: '',
        resolvedStackTraceForTesting: stackTrace,
        resolvedCauseForTesting: cause,
      });

      assert.strictEqual(error.message, 'Uncaught Error: effect');
      assert.strictEqual(error.stackTrace, stackTrace);
      assert.strictEqual(error.cause, cause);
      assert.strictEqual(error.cause?.message, 'cause message');
    });

    it('stops resolving a cyclic cause chain after 10 causes', async () => {
      const session = createMockCDPSession();
      const send: sinon.SinonStub = session.send;
      let lookups = 0;
      // CDP returns a new object id on every lookup of the same error.
      const selfCausedError = (): Protocol.Runtime.RemoteObject => ({
        type: 'object',
        subtype: 'error',
        className: 'Error',
        description: 'Error: self-cause',
        objectId: `error-${++lookups}`,
      });
      send.withArgs('Runtime.getProperties').callsFake(async () => {
        // Ends an unbounded chain so that the test fails instead of hanging.
        if (lookups > 100) {
          throw new Error('The cause chain is not bounded.');
        }
        return {
          result: [
            {
              name: 'cause',
              configurable: true,
              enumerable: true,
              value: selfCausedError(),
            },
          ],
        };
      });
      send.withArgs('Runtime.getExceptionDetails').callsFake(async () => ({
        exceptionDetails: exceptionDetails({
          text: 'Error: self-cause',
          exception: selfCausedError(),
        }),
      }));

      const error = await SymbolizedError.fromDetails({
        details: exceptionDetails({exception: selfCausedError()}),
        targetId: '',
        session,
        includeStackAndCause: true,
      });

      let causes = 0;
      for (let cause = error.cause; cause; cause = cause.cause) {
        assert.strictEqual(cause.message, 'Error: self-cause');
        causes++;
      }
      assert.strictEqual(causes, 10);
      sinon.assert.callCount(send.withArgs('Runtime.getProperties'), 10);
    });
  });

  describe('fromError', () => {
    it('extracts the message from the error description', async () => {
      const error = await SymbolizedError.fromError({
        error: {
          type: 'object',
          subtype: 'error',
          className: 'TypeError',
          description:
            'TypeError: x is not a function\n    at bar (http://example.com/b.js:5:3)',
        },
        targetId: '',
      });

      assert.strictEqual(error.message, 'TypeError: x is not a function');
      assert.strictEqual(error.stackTrace, undefined);
      assert.strictEqual(error.cause, undefined);
    });

    it('uses the full description when there are no stack frames', async () => {
      const error = await SymbolizedError.fromError({
        error: {
          type: 'object',
          subtype: 'error',
          className: 'TypeError',
          description: 'TypeError: nope',
        },
        targetId: '',
      });

      assert.strictEqual(error.message, 'TypeError: nope');
    });

    it('uses the value of a primitive error without a description', async () => {
      const error = await SymbolizedError.fromError({
        error: {
          type: 'string',
          value: 'oops',
        },
        targetId: '',
      });

      assert.strictEqual(error.message, 'oops');
    });
  });
});
