// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import zlib from 'node:zlib';

import type {ParsedArguments} from '../config/mcp-options.js';
import {NetworkOverridesFormatter} from '../formatters/NetworkOverridesFormatter.js';
import type {InsightName, TraceResult} from '../processors/PerformanceTrace.js';
import {loadBrowser, zod} from '../third_party/index.js';
import {getErrorMessage} from '../utils/errorHandling.js';
import {logger} from '../utils/logger.js';

import {ToolCategory} from './categories.js';
import {
  definePageTool,
  type Context,
  type Response,
  type ContextPage,
  type PageToolFactory,
} from './ToolDefinition.js';

const traceFilePathDescription =
  'The absolute file path, or a file path relative to the current working directory, ' +
  'to save the raw trace data. For example, trace.json.gz (compressed) or trace.json (uncompressed).';

export const startTrace: PageToolFactory = definePageTool(() => ({
  name: 'performance_start_trace',
  description: `Start a performance trace on the target webpage. Use to find frontend performance issues, Core Web Vitals (LCP, INP, CLS), and improve page load speed.`,
  annotations: {
    category: ToolCategory.PERFORMANCE,
    readOnlyHint: false,
  },
  schema: {
    reload: zod
      .boolean()
      .default(true)
      .describe(
        'Determines if, once tracing has started, the target page should be automatically reloaded. Navigate the page to the right URL using the navigate_page tool BEFORE starting the trace if reload or autoStop is set to true.',
      ),
    autoStop: zod
      .boolean()
      .default(true)
      .describe(
        'Determines if the trace recording should be automatically stopped.',
      ),
    ignoreCache: zod
      .boolean()
      .optional()
      .describe(
        'Whether to bypass the HTTP cache when reloading the page, to measure a cold page load. Only applies if reload is true. Active network mocks always disable the page HTTP cache.',
      ),
    filePath: zod
      .string()
      .optional()
      .describe(
        traceFilePathDescription +
          ' When autoStop is false, this path is used unless performance_stop_trace specifies another path.',
      ),
  },
  blockedByDialog: true,
  concurrency: 'exclusive',
  verifyFilesSchema: {
    filePath: true,
  },
  handler: async (request, response, context) => {
    if (context.isRunningPerformanceTrace()) {
      response.appendResponseLine(
        'Error: a performance trace is already running. Use performance_stop_trace to stop it. Only one trace can be running at any given time.',
      );
      return;
    }
    const page = request.page;
    const networkOverrides = page.listNetworkMocks();
    const {warning} = new NetworkOverridesFormatter(networkOverrides).toJSON();
    if (warning) {
      response.appendResponseLine(warning);
    }
    const pageUrlForTracing = page.pptrPage.url();
    page.setRunningPerformanceTrace({filePath: request.params.filePath});

    try {
      if (request.params.reload) {
        // Before starting the recording, navigate to about:blank to clear out any state.
        // We use `load` because `networkidle0` is known to be flaky for about:blank in Puppeteer.
        await page.pptrPage.goto('about:blank', {
          waitUntil: 'load',
        });
      }

      const {DevTools} = await loadBrowser();
      const categories = [
        '-*',
        ...DevTools.TracingDefaultCategories,
        // These categories are optional in DevTools, but enabled by default in the DevTools UI, so we enable them here too.
        ...DevTools.TracingOptionalCategories.JsSampling,
        ...DevTools.TracingOptionalCategories.Screenshot,
      ];
      await page.pptrPage.tracing.start({
        categories,
        bufferSize: 1200 * 1000,
      });

      if (request.params.reload) {
        const ignoreCache =
          request.params.ignoreCache === true && networkOverrides.length === 0;
        if (ignoreCache) {
          // Disable the HTTP cache so that the main document and all
          // subresources are fetched from the network, like a hard reload.
          await page.pptrPage.setCacheEnabled(false);
        }
        try {
          await page.pptrPage.goto(pageUrlForTracing, {
            waitUntil: ['load'],
          });
        } finally {
          if (ignoreCache) {
            await page.pptrPage.setCacheEnabled(true);
          }
        }
      }

      if (request.params.autoStop) {
        await new Promise(resolve => setTimeout(resolve, 5_000));
        await stopTracingAndAppendOutput(
          page,
          response,
          context,
          request.params.filePath,
        );
      } else {
        response.appendResponseLine(
          `The performance trace is being recorded. Use performance_stop_trace to stop it.`,
        );
      }
    } catch (error) {
      // If a setup step (navigation, tracing.start) throws before
      // stopTracingAndAppendOutput runs, stop the trace and clear its state
      // so a failed start does not block future traces.
      if (context.isRunningPerformanceTrace()) {
        try {
          await page.pptrPage.tracing.stop();
        } catch {
          // Tracing may not have started yet; ignore.
        }
        page.setRunningPerformanceTrace(null);
      }
      throw error;
    }
  },
}));

export const stopTrace: PageToolFactory = definePageTool(
  (args: ParsedArguments) => ({
    name: 'performance_stop_trace',
    description:
      'Stop the active performance trace recording on the target webpage.',
    annotations: {
      category: ToolCategory.PERFORMANCE,
      readOnlyHint: false,
    },
    schema: {
      filePath: zod
        .string()
        .optional()
        .describe(
          traceFilePathDescription +
            ' If omitted, uses the path provided to performance_start_trace.',
        ),
    },
    blockedByDialog: true,
    concurrency: 'exclusive',
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      if (!context.isRunningPerformanceTrace()) {
        response.appendResponseLine(
          'Error: no active performance trace recording to stop.',
        );
        return;
      }
      const page = request.page;
      const trace = page.getRunningPerformanceTrace();
      if (!trace) {
        const tracedPage = context
          .getPages()
          .find(p => p.getRunningPerformanceTrace());
        const pageHint = tracedPage ? ` on page ${tracedPage.id}` : '';
        const actionHint = tracedPage
          ? args.pageIdRouting
            ? `Pass pageId: ${tracedPage.id} to performance_stop_trace to stop it.`
            : `Select page ${tracedPage.id} with select_page first, then call performance_stop_trace.`
          : 'Select the page that started the trace and try again.';
        response.appendResponseLine(
          `Error: the active performance trace is running${pageHint}, not on page ${page.id}. ${actionHint}`,
        );
        return;
      }
      const {warning} = new NetworkOverridesFormatter(
        page.listNetworkMocks(),
      ).toJSON();
      if (warning) {
        response.appendResponseLine(warning);
      }
      await stopTracingAndAppendOutput(
        page,
        response,
        context,
        request.params.filePath ?? trace.filePath,
      );
    },
  }),
);

export const analyzeInsight: PageToolFactory = definePageTool(() => ({
  name: 'performance_analyze_insight',
  description:
    'Provides more detailed information on a specific Performance Insight of an insight set that was highlighted in the results of a trace recording.',
  annotations: {
    category: ToolCategory.PERFORMANCE,
    readOnlyHint: true,
  },
  schema: {
    insightSetId: zod
      .string()
      .describe(
        'The id for the specific insight set. Only use the ids given in the "Available insight sets" list.',
      ),
    insightName: zod
      .string()
      .describe(
        'The name of the Insight you want more information on. For example: "DocumentLatency" or "LCPBreakdown"',
      ),
  },
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response, context) => {
    const lastRecording = context.recordedTraces().at(-1);
    if (!lastRecording) {
      response.appendResponseLine(
        'No recorded traces found. Record a performance trace so you have Insights to analyze.',
      );
      return;
    }

    response.attachTraceInsight(
      lastRecording,
      request.params.insightSetId,
      request.params.insightName as InsightName,
    );
  },
}));

export const analyzeCustomTrack: PageToolFactory = definePageTool(() => ({
  name: 'performance_analyze_custom_track',
  description:
    'Analyzes a custom extensibility track (from console.timeStamp or performance.measure) in the most recently recorded performance trace, returning top entry inclusive durations and paginated individual entries. Applies only to custom tracks listed under "# Custom tracks" in the trace summary, not built-in tracks such as Main, Network, or Frames.',
  annotations: {
    category: ToolCategory.PERFORMANCE,
    readOnlyHint: true,
  },
  schema: {
    trackName: zod
      .string()
      .min(1)
      .describe(
        'Name of the custom track to inspect, as shown in the trace summary.',
      ),
    trackGroup: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Optional track group name to disambiguate tracks with the same name.',
      ),
    min: zod
      .number()
      .optional()
      .describe(
        'Optional start time in absolute trace-clock microseconds from Trace bounds.',
      ),
    max: zod
      .number()
      .optional()
      .describe(
        'Optional end time in absolute trace-clock microseconds from Trace bounds.',
      ),
    pageSize: zod
      .number()
      .int()
      .min(1)
      .max(500)
      .default(50)
      .describe(
        'Maximum number of entries to return per page (1-500). Defaults to 50.',
      ),
    pageIdx: zod
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe('Zero-based page index of entries to return. Defaults to 0.'),
  },
  blockedByDialog: false,
  concurrency: 'exclusive',
  verifyFilesSchema: {},
  handler: async (request, response, context) => {
    const lastRecording = context.recordedTraces().at(-1);
    if (!lastRecording) {
      response.appendResponseLine(
        'No recorded traces found. Record a performance trace first with performance_start_trace.',
      );
      return;
    }

    response.attachTraceCustomTrack(lastRecording, request.params);
  },
}));

async function stopTracingAndAppendOutput(
  page: ContextPage,
  response: Response,
  context: Context,
  filePath?: string,
): Promise<void> {
  try {
    const traceEventsBuffer = await page.pptrPage.tracing.stop();
    if (filePath && traceEventsBuffer) {
      try {
        const extension = filePath.endsWith('.gz') ? '.gz' : '.json';
        let dataToWrite: Uint8Array = traceEventsBuffer;
        if (extension === '.gz') {
          dataToWrite = await new Promise((resolve, reject) => {
            zlib.gzip(traceEventsBuffer, (error, result) => {
              if (error) {
                reject(error);
              } else {
                resolve(result);
              }
            });
          });
        }
        const file = await context.saveFile(dataToWrite, filePath, extension);
        response.appendResponseLine(
          `The raw trace data was saved to ${file.filename}.`,
        );
      } catch (error) {
        const cause: unknown = error instanceof Error ? error.cause : undefined;
        const details =
          cause === undefined ? '' : ` (${getErrorMessage(cause)})`;
        response.appendResponseLine(
          `Warning: Could not save the raw trace data. ${getErrorMessage(error)}${details}`,
        );
      }
    }
    const {parseRawTraceBuffer, traceResultIsSuccess} =
      await import('../processors/PerformanceTrace.js');
    const result = await parseRawTraceBuffer(traceEventsBuffer, {
      cpuThrottling: page.cpuThrottlingRate,
      networkThrottling: page.networkConditions ?? undefined,
    });
    response.appendResponseLine('The performance trace has been stopped.');
    if (traceResultIsSuccess(result)) {
      if (context.isCruxEnabled()) {
        await populateCruxData(result);
      }
      context.storeTraceRecording(result);
      response.attachTraceSummary(result);
    } else {
      throw new Error(
        `There was an unexpected error parsing the trace: ${result.error}`,
      );
    }
  } finally {
    page.setRunningPerformanceTrace(null);
  }
}

/** We tell CrUXManager to fetch data so it's available when DevTools.PerformanceTraceFormatter is invoked */
async function populateCruxData(result: TraceResult): Promise<void> {
  logger?.('populateCruxData called');
  const {DevTools} = await loadBrowser();
  const cruxManager = DevTools.CrUXManager.CrUXManager.instance();
  // go/jtfbx. Yes, we're aware this API key is public. ;)
  cruxManager.setEndpointForTesting(
    'https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=AIzaSyBn5gimNjhiEyA_euicSKko6IlD3HdgUfk',
  );
  const cruxSetting =
    DevTools.Common.Settings.Settings.instance().createSetting('field-data', {
      enabled: true,
    });
  cruxSetting.set({enabled: true});

  // Gather URLs to fetch CrUX data for
  const urls = [...(result.parsedTrace.insights?.values() ?? [])].map(c =>
    c.url.toString(),
  );
  urls.push(result.parsedTrace.data.Meta.mainFrameURL);
  const urlSet = new Set(urls);

  if (urlSet.size === 0) {
    logger?.('No URLs found for CrUX data');
    return;
  }

  logger?.(
    `Fetching CrUX data for ${urlSet.size} URLs: ${Array.from(urlSet).join(', ')}`,
  );
  const cruxData = await Promise.all(
    Array.from(urlSet).map(async url => {
      const data = await cruxManager.getFieldDataForPage(url);
      logger?.(`CrUX data for ${url}: ${data ? 'found' : 'not found'}`);
      return data;
    }),
  );

  result.parsedTrace.metadata.cruxFieldData = cruxData;
}
