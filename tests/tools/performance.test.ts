// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it, beforeEach} from 'node:test';
import zlib from 'node:zlib';
import sinon from 'sinon';

import {McpPage} from '../../src/McpPage.js';
import {
  parseRawTraceBuffer,
  type TraceResult,
  traceResultIsSuccess,
} from '../../src/processors/PerformanceTrace.js';
import {DevTools, Locator} from '../../src/third_party/browser.js';
import {
  analyzeCustomTrack,
  analyzeInsight,
  startTrace,
  stopTrace,
} from '../../src/tools/performance.js';
import {
  createHandlerMocks,
  createMockPuppeteerPage,
  createMockPuppeteerTarget,
  createMockServerConfig,
} from '../mocks.js';
import {loadTraceAsBuffer} from '../trace-processing/fixtures/load.js';
import {withMcpContext} from '../utils.js';

describe('performance', () => {
  beforeEach(() => {
    sinon.stub(globalThis, 'fetch').callsFake(async url => {
      const cruxEndpoint =
        'https://chromeuxreport.googleapis.com/v1/records:queryRecord';
      if (url.toString().startsWith(cruxEndpoint)) {
        return new Response(JSON.stringify(cruxResponseFixture()), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });
  });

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

    it('can autostop and store a recording', async () => {
      const rawData = loadTraceAsBuffer('basic-trace.json.gz');

      await withMcpContext(async (response, context, args) => {
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        sinon
          .stub(selectedPage, 'url')
          .callsFake(() => 'https://trace.example/');
        sinon.stub(selectedPage, 'goto').callsFake(() => Promise.resolve(null));
        const startTracingStub = sinon.stub(selectedPage.tracing, 'start');
        const clock = sinon.useFakeTimers({toFake: ['setTimeout']});
        const stopTracingStub = sinon
          .stub(selectedPage.tracing, 'stop')
          .callsFake(async () => {
            clock.restore();
            return rawData;
          });

        const handlerPromise = startTrace(args).handler(
          {
            params: {reload: true, autoStop: true},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        // Fake only the 5s autoStop wait; tracing.stop restores real timers
        // before TraceEngine yields via setTimeout(0).
        await clock.tickAsync(5_000);
        clock.restore();
        await handlerPromise;

        sinon.assert.calledOnce(startTracingStub);
        sinon.assert.calledOnce(stopTracingStub);
        assert.strictEqual(
          context.isRunningPerformanceTrace(),
          false,
          'Tracing was stopped',
        );
        assert.strictEqual(context.recordedTraces().length, 1);
        assert.ok(
          response.responseLines
            .join('\n')
            .match(/The performance trace has been stopped/),
        );
      });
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

    it('supports filePath', async () => {
      const rawData = loadTraceAsBuffer('basic-trace.json.gz');
      // rawData is the decompressed buffer (based on loadTraceAsBuffer implementation).
      // We want to simulate saving it as a .gz file, so the tool should compress it.
      const expectedCompressedData = zlib.gzipSync(rawData);

      await withMcpContext(async (response, context, args) => {
        const filePath = 'test-trace.json.gz';
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        sinon
          .stub(selectedPage, 'url')
          .callsFake(() => 'https://trace.example/');
        sinon.stub(selectedPage, 'goto').callsFake(() => Promise.resolve(null));
        sinon.stub(selectedPage.tracing, 'start');
        const clock = sinon.useFakeTimers({toFake: ['setTimeout']});
        sinon.stub(selectedPage.tracing, 'stop').callsFake(async () => {
          clock.restore();
          return rawData;
        });
        const saveFileStub = sinon
          .stub(context, 'saveFile')
          .resolves({filename: filePath});

        const handlerPromise = startTrace(args).handler(
          {
            params: {reload: true, autoStop: true, filePath},
            page: context.getSelectedMcpPage(),
          },
          response,
          context,
        );
        // Fake only the 5s autoStop wait; tracing.stop restores real timers
        // before gzip and TraceEngine's setTimeout(0) yields run.
        await clock.tickAsync(5_000);
        clock.restore();
        await handlerPromise;

        assert.ok(
          response.responseLines.includes(
            `The raw trace data was saved to ${filePath}.`,
          ),
        );
        sinon.assert.calledOnce(saveFileStub);
        const [savedData, savedPath] = saveFileStub.firstCall.args;
        assert.strictEqual(savedPath, filePath);
        // Compare the saved data with expected compressed data
        // We can't compare buffers directly with strictEqual easily if they are different instances, but deepStrictEqual works for Buffers.
        assert.deepStrictEqual(savedData, expectedCompressedData);
      });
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

    it('will stop the trace and return trace info when a trace is running', async () => {
      const rawData = loadTraceAsBuffer('basic-trace.json.gz');
      await withMcpContext(async (response, context, args) => {
        context.getSelectedMcpPage().setRunningPerformanceTrace({});
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        const stopTracingStub = sinon
          .stub(selectedPage.tracing, 'stop')
          .callsFake(async () => {
            return rawData;
          });
        await stopTrace(args).handler(
          {params: {}, page: context.getSelectedMcpPage()},
          response,
          context,
        );
        assert.ok(
          response.responseLines.includes(
            'The performance trace has been stopped.',
          ),
        );
        assert.strictEqual(context.recordedTraces().length, 1);
        sinon.assert.calledOnce(stopTracingStub);
      });
    });

    it('throws an error if parsing the trace buffer fails', async () => {
      await withMcpContext(async (response, context, args) => {
        context.getSelectedMcpPage().setRunningPerformanceTrace({});
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        sinon
          .stub(selectedPage.tracing, 'stop')
          .returns(Promise.resolve(undefined));

        await assert.rejects(
          stopTrace(args).handler(
            {params: {}, page: context.getSelectedMcpPage()},
            response,
            context,
          ),
          /There was an unexpected error parsing the trace/,
        );
      });
    });

    it('supports filePath', async () => {
      const rawData = loadTraceAsBuffer('basic-trace.json.gz');
      await withMcpContext(async (response, context, args) => {
        const filePath = 'test-trace.json';
        context.getSelectedMcpPage().setRunningPerformanceTrace({});
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        const stopTracingStub = sinon
          .stub(selectedPage.tracing, 'stop')
          .resolves(rawData);
        const saveFileStub = sinon
          .stub(context, 'saveFile')
          .resolves({filename: filePath});

        await stopTrace(args).handler(
          {params: {filePath}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        sinon.assert.calledOnce(stopTracingStub);
        sinon.assert.calledOnce(saveFileStub);
        sinon.assert.calledWith(saveFileStub, rawData, filePath);
        assert.ok(
          response.responseLines.includes(
            `The raw trace data was saved to ${filePath}.`,
          ),
        );
      });
    });

    it('does not fetch CrUX data if performanceCrux is false', async () => {
      // Needs a trace with insight sets so the field-data line is rendered.
      const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
      await withMcpContext(
        async (response, context, args) => {
          context.getSelectedMcpPage().setRunningPerformanceTrace({});
          const selectedPage = context.getSelectedMcpPage().pptrPage;
          sinon.stub(selectedPage.tracing, 'stop').resolves(rawData);

          await stopTrace(args).handler(
            {params: {}, page: context.getSelectedMcpPage()},
            response,
            context,
          );

          const cruxEndpoint =
            'https://chromeuxreport.googleapis.com/v1/records:queryRecord';
          const cruxCall = (globalThis.fetch as sinon.SinonStub)
            .getCalls()
            .find(call => call.args[0].toString().startsWith(cruxEndpoint));
          assert.strictEqual(
            cruxCall,
            undefined,
            'CrUX fetch should not have been called',
          );

          const result = await response.handle(context);
          const fullOutput = result.content
            .map(c => (c.type === 'text' ? c.text : ''))
            .join('\n');
          assert.ok(
            fullOutput.includes(
              'Metrics (field / real users): n/a – field data not fetched',
            ),
            'Summary should say field data was not fetched',
          );
          assert.ok(
            !fullOutput.includes('no data for this page in CrUX'),
            'Summary should not claim CrUX has no data',
          );
        },
        {performanceCrux: false},
      );
    });

    it('fetches CrUX data for desktop and includes it in the summary', async () => {
      const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
      await withMcpContext(async (response, context, args) => {
        context.getSelectedMcpPage().setRunningPerformanceTrace({});
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        sinon.stub(selectedPage.tracing, 'stop').resolves(rawData);

        const fetchStub = globalThis.fetch as sinon.SinonStub;
        fetchStub.resetHistory();
        fetchStub.callsFake(async (url, options) => {
          const body = options?.body ? JSON.parse(options.body as string) : {};
          const requestedUrl = body.url || body.origin || 'https://web.dev/';
          const lcp = body.formFactor === 'DESKTOP' ? 1000 : 2595;
          return new Response(
            JSON.stringify(cruxResponseFixture(requestedUrl, lcp)),
            {
              status: 200,
              headers: {'Content-Type': 'application/json'},
            },
          );
        });

        await stopTrace(args).handler(
          {params: {}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        const result = await response.handle(context);
        const fullOutput = result.content
          .map(c => (c.type === 'text' ? c.text : ''))
          .join('\n');

        assert.ok(fetchStub.called, 'CrUX fetch should have been called');
        assert.ok(
          fullOutput.includes('Metrics (field / real users)'),
          'Summary should include field data',
        );
        assert.ok(
          fullOutput.includes('LCP: 1000 ms'),
          'Summary should include desktop LCP value',
        );
      });
    });

    it('fetches CrUX data for mobile and includes it in the summary', async () => {
      const rawData = loadTraceAsBuffer('web-dev-with-commit.json.gz');
      // Use a unique URL to avoid cache issues
      const jsonString = new TextDecoder().decode(rawData);
      const modifiedJsonString = jsonString.replaceAll(
        'https://web.dev/',
        'https://mobile.web.dev/',
      );
      const modifiedData = new TextEncoder().encode(modifiedJsonString);

      await withMcpContext(async (response, context, args) => {
        context.getSelectedMcpPage().setRunningPerformanceTrace({});
        const selectedPage = context.getSelectedMcpPage().pptrPage;
        sinon.stub(selectedPage.tracing, 'stop').resolves(modifiedData);

        // Emulate mobile
        await context.getSelectedMcpPage().emulate({
          viewport: {
            width: 375,
            height: 667,
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
          },
        });

        const fetchStub = globalThis.fetch as sinon.SinonStub;
        fetchStub.resetHistory();
        fetchStub.callsFake(async (url, options) => {
          const body = options?.body ? JSON.parse(options.body as string) : {};
          const requestedUrl = body.url || body.origin || 'https://web.dev/';
          const lcp = body.formFactor === 'PHONE' ? 2000 : 2595;
          return new Response(
            JSON.stringify(cruxResponseFixture(requestedUrl, lcp)),
            {
              status: 200,
              headers: {'Content-Type': 'application/json'},
            },
          );
        });

        await stopTrace(args).handler(
          {params: {}, page: context.getSelectedMcpPage()},
          response,
          context,
        );

        const result = await response.handle(context);
        const fullOutput = result.content
          .map(c => (c.type === 'text' ? c.text : ''))
          .join('\n');

        assert.ok(fetchStub.called, 'CrUX fetch should have been called');
        assert.ok(
          fullOutput.includes('Metrics (field / real users)'),
          'Summary should include field data',
        );
        assert.ok(
          fullOutput.includes('LCP: 2000 ms'),
          'Summary should include mobile LCP value',
        );
      });
    });
  });
});

function cruxResponseFixture(url = 'https://web.dev/', lcp = 2595) {
  // Ideally we could use `mockResponse` from 'chrome-devtools-frontend/front_end/models/crux-manager/CrUXManager.test.ts'
  // But test files are not published in the cdtf npm package.
  return {
    record: {
      key: {
        url,
      },
      metrics: {
        form_factors: {
          fractions: {desktop: 0.5056, phone: 0.4796, tablet: 0.0148},
        },
        largest_contentful_paint: {
          histogram: [
            {start: 0, end: 2500, density: 0.7309},
            {start: 2500, end: 4000, density: 0.163},
            {start: 4000, density: 0.1061},
          ],
          percentiles: {p75: lcp},
        },
        largest_contentful_paint_image_element_render_delay: {
          percentiles: {p75: 786},
        },
        largest_contentful_paint_image_resource_load_delay: {
          percentiles: {p75: 86},
        },
        largest_contentful_paint_image_time_to_first_byte: {
          percentiles: {p75: 1273},
        },
        cumulative_layout_shift: {
          histogram: [
            {start: '0.00', end: '0.10', density: 0.8665},
            {start: '0.10', end: '0.25', density: 0.0716},
            {start: '0.25', density: 0.0619},
          ],
          percentiles: {p75: '0.06'},
        },
        interaction_to_next_paint: {
          histogram: [
            {start: 0, end: 200, density: 0.8414},
            {start: 200, end: 500, density: 0.1081},
            {start: 500, density: 0.0505},
          ],
          percentiles: {p75: 140},
        },
        largest_contentful_paint_image_resource_load_duration: {
          percentiles: {p75: 451},
        },
        round_trip_time: {
          histogram: [
            {start: 0, end: 75, density: 0.3663},
            {start: 75, end: 275, density: 0.5089},
            {start: 275, density: 0.1248},
          ],
          percentiles: {p75: 178},
        },
        first_contentful_paint: {
          histogram: [
            {start: 0, end: 1800, density: 0.5899},
            {start: 1800, end: 3000, density: 0.2439},
            {start: 3000, density: 0.1662},
          ],
          percentiles: {p75: 2425},
        },
      },
      collectionPeriod: {
        firstDate: {year: 2025, month: 12, day: 8},
        lastDate: {year: 2026, month: 1, day: 4},
      },
    },
  };
}
