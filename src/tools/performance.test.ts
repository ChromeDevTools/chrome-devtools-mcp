// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockPuppeteerPage,
  createMockPuppeteerTarget,
  createMockServerConfig,
} from '../../tests/mocks.js';
import {loadTraceAsBuffer} from '../../tests/trace-processing/fixtures/load.js';
import {McpPage} from '../McpPage.js';
import {
  parseRawTraceBuffer,
  type TraceResult,
  traceResultIsSuccess,
} from '../processors/PerformanceTrace.js';
import {DevTools, Locator} from '../third_party/browser.js';

import {
  analyzeCustomTrack,
  analyzeInsight,
  startTrace,
  stopTrace,
} from './performance.js';

describe('performance', () => {
  describe('performance_start_trace', () => {
    it('starts a trace recording and reloads the page by default', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.isRunningPerformanceTrace.returns(false);
      page.pptrPage.url.returns('https://trace.example/');

      await startTrace(args).handler(
        {
          params: {reload: true, autoStop: false},
          page,
        },
        response,
        context,
      );

      sinon.assert.calledTwice(page.pptrPage.goto);
      sinon.assert.calledWithExactly(
        page.pptrPage.goto.firstCall,
        'about:blank',
        {waitUntil: 'load'},
      );
      sinon.assert.calledWithExactly(
        page.pptrPage.goto.secondCall,
        'https://trace.example/',
        {waitUntil: ['load']},
      );
      sinon.assert.calledOnceWithExactly(page.pptrPage.tracing.start, {
        categories: [
          '-*',
          ...DevTools.TracingDefaultCategories,
          ...DevTools.TracingOptionalCategories.JsSampling,
          ...DevTools.TracingOptionalCategories.Screenshot,
        ],
        bufferSize: 1200 * 1000,
      });
      sinon.assert.calledOnceWithExactly(page.setRunningPerformanceTrace, {
        filePath: undefined,
      });
      sinon.assert.calledWithMatch(
        response.appendResponseLine,
        sinon.match(/The performance trace is being recorded/),
      );
    });

    it('does not reload when reload is false', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.isRunningPerformanceTrace.returns(false);
      page.pptrPage.url.returns('https://trace.example/');

      await startTrace(args).handler(
        {
          params: {reload: false, autoStop: false},
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnce(page.pptrPage.tracing.start);
      sinon.assert.notCalled(page.pptrPage.goto);
      sinon.assert.calledOnceWithExactly(page.setRunningPerformanceTrace, {
        filePath: undefined,
      });
    });

    it('disables the cache during the reload when ignoreCache is set', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.url.returns('https://cold-load.example/');

      await startTrace(args).handler(
        {params: {reload: true, autoStop: false, ignoreCache: true}, page},
        response,
        context,
      );

      const {goto, setCacheEnabled} = page.pptrPage;
      sinon.assert.calledTwice(setCacheEnabled);
      sinon.assert.calledWithExactly(setCacheEnabled.firstCall, false);
      sinon.assert.calledWithExactly(setCacheEnabled.secondCall, true);
      sinon.assert.calledWithExactly(
        goto.secondCall,
        'https://cold-load.example/',
        {waitUntil: ['load']},
      );
      assert.ok(setCacheEnabled.firstCall.calledAfter(goto.firstCall));
      assert.ok(setCacheEnabled.firstCall.calledBefore(goto.secondCall));
      assert.ok(setCacheEnabled.secondCall.calledAfter(goto.secondCall));
    });

    it('re-enables the cache if the reload fails when ignoreCache is set', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.url.returns('https://cold-load.example/');
      const error = new Error('Navigation failed');
      page.pptrPage.goto.onSecondCall().rejects(error);

      await assert.rejects(
        startTrace(args).handler(
          {params: {reload: true, autoStop: false, ignoreCache: true}, page},
          response,
          context,
        ),
        error,
      );

      sinon.assert.calledTwice(page.pptrPage.setCacheEnabled);
      sinon.assert.calledWithExactly(
        page.pptrPage.setCacheEnabled.secondCall,
        true,
      );
    });

    it('does not touch the cache when ignoreCache is not set', async () => {
      const {page, context, response, args} = createHandlerMocks();
      page.pptrPage.url.returns('https://cold-load.example/');

      await startTrace(args).handler(
        {params: {reload: true, autoStop: false}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(page.setRunningPerformanceTrace, {
        filePath: undefined,
      });
      sinon.assert.notCalled(page.pptrPage.setCacheEnabled);
    });

    it('errors if a recording is already active', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.isRunningPerformanceTrace.returns(true);

      await startTrace(args).handler(
        {params: {reload: true, autoStop: false}, page},
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Error: a performance trace is already running. Use performance_stop_trace to stop it. Only one trace can be running at any given time.',
      );
      sinon.assert.notCalled(page.setRunningPerformanceTrace);
      sinon.assert.notCalled(page.pptrPage.goto);
    });

    it('clears the running trace if a setup step throws', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.isRunningPerformanceTrace
        .onFirstCall()
        .returns(false)
        .onSecondCall()
        .returns(true);
      page.pptrPage.url.returns('https://trace.example/');
      page.pptrPage.goto.rejects(new Error('Navigation failed'));

      await assert.rejects(
        startTrace(args).handler(
          {
            params: {reload: true, autoStop: true},
            page,
          },
          response,
          context,
        ),
        /Navigation failed/,
      );

      sinon.assert.notCalled(page.pptrPage.tracing.start);
      sinon.assert.calledOnce(page.pptrPage.tracing.stop);
      sinon.assert.calledTwice(page.setRunningPerformanceTrace);
      sinon.assert.calledWithExactly(
        page.setRunningPerformanceTrace.firstCall,
        {filePath: undefined},
      );
      sinon.assert.calledWithExactly(
        page.setRunningPerformanceTrace.secondCall,
        null,
      );
    });
  });

  async function parseTrace(fileName: string): Promise<TraceResult> {
    const rawData = loadTraceAsBuffer(fileName);
    const result = await parseRawTraceBuffer(rawData);
    if (!traceResultIsSuccess(result)) {
      assert.fail(`Unexpected trace parse error: ${result.error}`);
    }
    return result;
  }

  describe('performance_analyze_insight', () => {
    it('returns the information on the insight', async () => {
      const trace = await parseTrace('web-dev-with-commit.json.gz');
      const {page, context, response, args} = createHandlerMocks();
      context.recordedTraces.returns([trace]);

      await analyzeInsight(args).handler(
        {
          params: {
            insightSetId: 'NAVIGATION_0',
            insightName: 'LCPBreakdown',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.attachTraceInsight,
        trace,
        'NAVIGATION_0',
        'LCPBreakdown',
      );
    });

    it('returns an error if no trace has been recorded', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.recordedTraces.returns([]);

      await analyzeInsight(args).handler(
        {
          params: {
            insightSetId: '8463DF94CD61B265B664E7F768183DE3',
            insightName: 'LCPBreakdown',
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'No recorded traces found. Record a performance trace so you have Insights to analyze.',
      );
      sinon.assert.notCalled(response.attachTraceInsight);
    });
  });

  describe('performance_analyze_custom_track', () => {
    it('forwards trace and options to attachTraceCustomTrack', async () => {
      const trace = await parseTrace('basic-trace.json.gz');
      const {page, context, response, args} = createHandlerMocks();
      context.recordedTraces.returns([trace]);

      await analyzeCustomTrack(args).handler(
        {
          params: {
            trackGroup: 'Wiz',
            trackName: 'Runtime',
            min: 1_000_000,
            max: 1_005_000,
            pageSize: 20,
            pageIdx: 1,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.attachTraceCustomTrack,
        trace,
        {
          trackGroup: 'Wiz',
          trackName: 'Runtime',
          min: 1_000_000,
          max: 1_005_000,
          pageSize: 20,
          pageIdx: 1,
        },
      );
      sinon.assert.notCalled(response.appendResponseLine);
    });

    it('returns an error when no trace has been recorded', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.recordedTraces.returns([]);

      await analyzeCustomTrack(args).handler(
        {
          params: {
            trackName: 'Runtime',
            pageSize: 50,
            pageIdx: 0,
          },
          page,
        },
        response,
        context,
      );

      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'No recorded traces found. Record a performance trace first with performance_start_trace.',
      );
      sinon.assert.notCalled(response.attachTraceCustomTrack);
    });
  });
  describe('performance_stop_trace', () => {
    it('returns an error message if no trace is running', async () => {
      const {page, context, response, args} = createHandlerMocks();
      context.isRunningPerformanceTrace.returns(false);

      await stopTrace(args).handler({params: {}, page}, response, context);

      sinon.assert.notCalled(page.setRunningPerformanceTrace);
      sinon.assert.notCalled(context.storeTraceRecording);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Error: no active performance trace recording to stop.',
      );
    });

    it('rejects stopping a trace on a page that is not recording and suggests select_page by default', async () => {
      const {page, context, response, args} = createHandlerMocks({
        pageIdRouting: false,
      });
      Object.defineProperty(page, 'id', {value: 2});
      page.getRunningPerformanceTrace.returns(null);

      const {page: tracedPage} = createHandlerMocks();
      Object.defineProperty(tracedPage, 'id', {value: 1});
      tracedPage.getRunningPerformanceTrace.returns({});

      context.isRunningPerformanceTrace.returns(true);
      context.getPages.returns([tracedPage, page]);

      await stopTrace(args).handler({params: {}, page}, response, context);

      sinon.assert.notCalled(page.pptrPage.tracing.stop);
      sinon.assert.notCalled(tracedPage.pptrPage.tracing.stop);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Error: the active performance trace is running on page 1, not on page 2. Select page 1 with select_page first, then call performance_stop_trace.',
      );
    });

    it('rejects stopping a trace on a page that is not recording and suggests pageId when pageIdRouting is enabled', async () => {
      const {page, context, response, args} = createHandlerMocks({
        pageIdRouting: true,
      });
      Object.defineProperty(page, 'id', {value: 2});
      page.getRunningPerformanceTrace.returns(null);

      const {page: tracedPage} = createHandlerMocks();
      Object.defineProperty(tracedPage, 'id', {value: 1});
      tracedPage.getRunningPerformanceTrace.returns({});

      context.isRunningPerformanceTrace.returns(true);
      context.getPages.returns([tracedPage, page]);

      await stopTrace(args).handler({params: {}, page}, response, context);

      sinon.assert.notCalled(page.pptrPage.tracing.stop);
      sinon.assert.notCalled(tracedPage.pptrPage.tracing.stop);
      sinon.assert.calledOnceWithExactly(
        response.appendResponseLine,
        'Error: the active performance trace is running on page 1, not on page 2. Pass pageId: 1 to performance_stop_trace to stop it.',
      );
    });

    for (const {title, stopPath, expectedPath} of [
      {
        title: 'saves a manual trace to the path supplied at start',
        stopPath: undefined,
        expectedPath: 'start.json',
      },
      {
        title: 'prefers the stop path over the start path',
        stopPath: 'override.json',
        expectedPath: 'override.json',
      },
    ]) {
      it(title, async () => {
        const {context, response, args} = createHandlerMocks();
        const pptrPage = createMockPuppeteerPage();
        const page = new McpPage(
          createMockPuppeteerTarget({page: pptrPage}),
          1,
          {
            config: createMockServerConfig(),
            locatorClass: Locator,
          },
        );
        const raw = loadTraceAsBuffer('basic-trace.json.gz');
        pptrPage.tracing.stop.resolves(raw);
        const filePath = 'start.json';
        context.saveFile.resolves({filename: expectedPath});
        try {
          await page.init();
          await startTrace(args).handler(
            {params: {reload: false, autoStop: false, filePath}, page},
            response,
            context,
          );
          sinon.assert.notCalled(context.saveFile);
          context.isRunningPerformanceTrace.returns(true);
          await stopTrace(args).handler(
            {params: {filePath: stopPath}, page},
            response,
            context,
          );
          sinon.assert.calledOnceWithExactly(
            context.saveFile,
            raw,
            expectedPath,
            '.json',
          );
          assert.strictEqual(page.getRunningPerformanceTrace(), null);
        } finally {
          page.dispose();
        }
      });
    }

    it('keeps the stopped trace when saving to the start path fails', async () => {
      const {page, context, response, args} = createHandlerMocks();
      const raw = loadTraceAsBuffer('basic-trace.json.gz');
      const filePath = 'start.json';
      context.isRunningPerformanceTrace.returns(true);
      page.getRunningPerformanceTrace.returns({filePath});
      page.pptrPage.tracing.stop.resolves(raw);
      context.saveFile.rejects(
        new Error('Could not write "start.json"', {
          cause: new Error('EACCES: permission denied'),
        }),
      );

      await stopTrace(args).handler({params: {}, page}, response, context);

      sinon.assert.calledOnceWithExactly(
        context.saveFile,
        raw,
        filePath,
        '.json',
      );
      sinon.assert.calledWithExactly(
        response.appendResponseLine,
        'Warning: Could not save the raw trace data. Could not write "start.json" (EACCES: permission denied)',
      );
      sinon.assert.calledOnce(context.storeTraceRecording);
      const trace = context.storeTraceRecording.firstCall.args[0];
      assert.ok(traceResultIsSuccess(trace));
      sinon.assert.calledOnceWithExactly(response.attachTraceSummary, trace);
      sinon.assert.calledOnceWithExactly(page.setRunningPerformanceTrace, null);
    });
  });
});
