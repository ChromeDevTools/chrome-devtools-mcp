// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import {pathToFileURL} from 'node:url';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockElementHandle,
  createMockMcpWorker,
  createMockParsedArguments,
  createMockWebWorker,
} from '../../tests/mocks.js';
import {zod} from '../third_party/index.js';

import {evaluateScript} from './script.js';

describe('script', () => {
  describe('browser_evaluate_script', () => {
    it('hands its page to the response before the function runs', async () => {
      const {page, response, context, args} = createHandlerMocks();
      page.waitForEventsAfterAction.callsFake(async () => {
        sinon.assert.calledOnceWithExactly(
          response.includeConsoleErrorsFrom,
          page,
        );
        return {};
      });

      await evaluateScript(args).handler(
        {params: {function: String(() => 1)}},
        response,
        context,
      );

      sinon.assert.calledOnce(page.waitForEventsAfterAction);
    });
    it(
      'rejects a pending evaluation when the request is cancelled',
      {timeout: 5_000},
      async () => {
        const {page, response, context, args} = createHandlerMocks();
        const controller = new AbortController();
        const {promise: started, resolve} = Promise.withResolvers<void>();
        page.pptrPage.evaluate.callsFake(() => {
          resolve();
          return new Promise<never>(() => {});
        });

        const evaluation = evaluateScript(args).handler(
          {params: {function: String(() => 1)}, signal: controller.signal},
          response,
          context,
        );
        await started;
        controller.abort();

        await assert.rejects(evaluation, {name: 'AbortError'});
      },
    );
    it(
      'rejects a pending service worker evaluation when the request is cancelled',
      {timeout: 5_000},
      async () => {
        const {context, response} = createHandlerMocks();
        const worker = createMockWebWorker();
        worker.evaluateHandle.resolves(createMockElementHandle().handle);
        const {promise: started, resolve} = Promise.withResolvers<void>();
        worker.evaluate.callsFake(() => {
          resolve();
          return new Promise<never>(() => {});
        });
        context.getWorkerById.returns(createMockMcpWorker({worker}));
        const controller = new AbortController();

        const evaluation = evaluateScript(
          createMockParsedArguments({categoryExtensions: true}),
        ).handler(
          {
            params: {function: String(() => 1), serviceWorkerId: 'sw-1'},
            signal: controller.signal,
          },
          response,
          context,
        );
        await started;
        controller.abort();

        await assert.rejects(evaluation, {name: 'AbortError'});
      },
    );
    it('evaluates in a service worker without loading an unloaded selected page', async () => {
      const {page, response, context} = createHandlerMocks();
      page.target.isUnloaded.returns(true);
      const worker = createMockWebWorker();
      worker.evaluate.resolves(JSON.stringify(1));
      context.getWorkerById.returns(createMockMcpWorker({worker}));

      await evaluateScript(
        createMockParsedArguments({categoryExtensions: true}),
      ).handler(
        {
          params: {function: String(() => 1), serviceWorkerId: 'sw-1'},
        },
        response,
        context,
      );

      sinon.assert.notCalled(page.init);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
      sinon.assert.calledOnce(worker.evaluate);
    });
    it('does not start an evaluation for an already cancelled request', async () => {
      const {page, response, context, args} = createHandlerMocks();
      const controller = new AbortController();
      controller.abort();

      await assert.rejects(
        evaluateScript(args).handler(
          {params: {function: String(() => 1)}, signal: controller.signal},
          response,
          context,
        ),
        {name: 'AbortError'},
      );

      sinon.assert.notCalled(page.pptrPage.evaluateHandle);
    });
    for (const {format, source, evaluated} of [
      {format: 'function', source: '() => 1', evaluated: '(\n() => 1\n)'},
      {format: 'script', source: '1 + 1', evaluated: '1 + 1'},
    ] satisfies Array<{
      format: 'function' | 'script';
      source: string;
      evaluated: string;
    }>) {
      it(`skips the second ${format} CDP call on abort`, async () => {
        const {page, response, context, args} = createHandlerMocks();
        const controller = new AbortController();
        const {handle} = createMockElementHandle();
        const disposed = new Promise<void>(resolve => {
          handle.dispose.callsFake(async () => resolve());
        });
        page.pptrPage.evaluateHandle.callsFake(async () => {
          controller.abort();
          return handle;
        });

        await assert.rejects(
          evaluateScript(args).handler(
            {params: {function: source, format}, signal: controller.signal},
            response,
            context,
          ),
          {name: 'AbortError'},
        );
        await disposed;

        sinon.assert.calledOnceWithExactly(
          page.pptrPage.evaluateHandle,
          evaluated,
        );
        sinon.assert.notCalled(page.pptrPage.evaluate);
      });
    }
    it('loads function source from a local file', async () => {
      const {page, response, context, args} = createHandlerMocks();
      const sourcePath = path.join(os.tmpdir(), 'function.js');
      context.loadResource.resolves('() => document.title;');

      await evaluateScript(args).handler(
        {params: {sourcePath}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        context.loadResource,
        pathToFileURL(sourcePath).href,
      );
      sinon.assert.calledOnce(page.waitForEventsAfterAction);
    });
    it('loads classic script source from a file URL', async () => {
      const {page, response, context, args} = createHandlerMocks();
      const sourcePath = pathToFileURL(
        path.join(os.tmpdir(), 'script.js'),
      ).href;
      context.loadResource.resolves(
        'document.body.dataset.source = "file"; document.body.dataset.source',
      );

      await evaluateScript(args).handler(
        {params: {sourcePath, format: 'script'}},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(context.loadResource, sourcePath);
      sinon.assert.calledOnce(page.waitForEventsAfterAction);
    });
    it('requires exactly one script source', async () => {
      const {response, context, args} = createHandlerMocks();
      await assert.rejects(
        evaluateScript(args).handler({params: {}}, response, context),
        /Specify exactly one of function or sourcePath/,
      );
      await assert.rejects(
        evaluateScript(args).handler(
          {
            params: {
              function: '() => true',
              sourcePath: 'script.js',
            },
          },
          response,
          context,
        ),
        /Specify exactly one of function or sourcePath/,
      );
    });
    it('rejects args for classic scripts', async () => {
      const {response, context, args} = createHandlerMocks();
      await assert.rejects(
        evaluateScript(args).handler(
          {
            params: {
              function: 'document.title',
              format: 'script',
              args: ['1_1'],
            },
          },
          response,
          context,
        ),
        /args cannot be used when format is "script"/,
      );
    });
    it('reports unreadable source files', async () => {
      const {response, context, args} = createHandlerMocks();
      const sourcePath = path.join(
        os.tmpdir(),
        'missing-evaluate-script-source.js',
      );
      context.loadResource.rejects(new Error('File not found'));
      await assert.rejects(
        evaluateScript(args).handler({params: {sourcePath}}, response, context),
        /Unable to read script source.*File not found/,
      );
      sinon.assert.calledOnceWithExactly(
        context.loadResource,
        pathToFileURL(sourcePath).href,
      );
    });
    it('throws without evaluating if a dialog is already open', async () => {
      const {page, response, context, args} = createHandlerMocks();
      page.throwIfDialogOpen.throws(
        new Error('A dialog is open (alert: hello).'),
      );
      await assert.rejects(
        evaluateScript(args).handler(
          {params: {function: '() => 1'}},
          response,
          context,
        ),
        {message: 'A dialog is open (alert: hello).'},
      );
      sinon.assert.calledOnceWithExactly(page.init, {emulateFocus: true});
      sinon.assert.calledOnceWithExactly(page.throwIfDialogOpen);
      sinon.assert.callOrder(page.init, page.throwIfDialogOpen);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
    });

    it('throws error when both pageId and serviceWorkerId are provided', async () => {
      const {page, context, response} = createHandlerMocks();
      await assert.rejects(
        evaluateScript(
          createMockParsedArguments({
            categoryExtensions: true,
          }),
        ).handler(
          {
            params: {
              function: String(() => 'test'),
              serviceWorkerId: 'example_service_worker',
              pageId: 1,
            },
          },
          response,
          context,
        ),
        {
          message: 'specify either a pageId or a serviceWorkerId.',
        },
      );
      sinon.assert.notCalled(context.getWorkers);
      sinon.assert.notCalled(context.getSelectedMcpPage);
      sinon.assert.notCalled(context.getPageById);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
      sinon.assert.notCalled(response.appendResponseLine);
    });

    it('throws error when args are provided with serviceWorkerId', async () => {
      const {page, context, response} = createHandlerMocks();
      await assert.rejects(
        evaluateScript(
          createMockParsedArguments({
            categoryExtensions: true,
          }),
        ).handler(
          {
            params: {
              function: String(() => 'test'),
              serviceWorkerId: 'example_service_worker',
              args: ['1_1'],
            },
          },
          response,
          context,
        ),
        {
          message:
            'args (element uids) cannot be used when evaluating in a service worker.',
        },
      );
      sinon.assert.notCalled(context.getWorkers);
      sinon.assert.notCalled(context.getSelectedMcpPage);
      sinon.assert.notCalled(context.getPageById);
      sinon.assert.notCalled(page.getElementByUid);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
      sinon.assert.notCalled(response.appendResponseLine);
    });

    it('throws error when pageId and serviceWorkerId are omitted with pageIdRouting', async () => {
      const {page, context, response} = createHandlerMocks();
      await assert.rejects(
        evaluateScript(
          createMockParsedArguments({
            categoryExtensions: true,
            pageIdRouting: true,
          }),
        ).handler(
          {
            params: {
              function: String(() => 'test'),
            },
          },
          response,
          context,
        ),
        {
          message: 'specify either a pageId or a serviceWorkerId.',
        },
      );
      sinon.assert.notCalled(context.getWorkers);
      sinon.assert.notCalled(context.getSelectedMcpPage);
      sinon.assert.notCalled(context.getPageById);
      sinon.assert.notCalled(page.waitForEventsAfterAction);
      sinon.assert.notCalled(response.appendResponseLine);
    });

    it('makes pageId optional in schema when categoryExtensions is true and pageIdRouting is true', () => {
      const args = createMockParsedArguments({
        categoryExtensions: true,
        pageIdRouting: true,
      });
      const tool = evaluateScript(args);
      const schema = zod.object(tool.schema);
      const validSw = schema.safeParse({
        function: '() => 1',
        serviceWorkerId: 'sw_1',
      });
      assert.strictEqual(validSw.success, true);

      const validPage = schema.safeParse({
        function: '() => 1',
        pageId: 1,
      });
      assert.strictEqual(validPage.success, true);
    });

    it('makes pageId required in schema when categoryExtensions is false and pageIdRouting is true', () => {
      const args = createMockParsedArguments({
        pageIdRouting: true,
      });
      const tool = evaluateScript(args);
      const schema = zod.object(tool.schema);
      const resultWithoutPageId = schema.safeParse({
        function: '() => 1',
      });
      assert.strictEqual(resultWithoutPageId.success, false);

      const resultWithPageId = schema.safeParse({
        function: '() => 1',
        pageId: 1,
      });
      assert.strictEqual(resultWithPageId.success, true);
    });
  });
});
