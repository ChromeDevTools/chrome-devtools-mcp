// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createHandlerMocks,
  createMockCDPSession,
  createMockCSSMatchedStyles,
  createMockCSSProperty,
  createMockCSSStyleDeclaration,
  createMockCSSStyleRule,
  createMockClassDiff,
  createMockClassDiffTotals,
  createMockConsoleMessage,
  createMockContextAnalysisResult,
  createMockDetailedClassDiff,
  createMockDiffObject,
  createMockExtension,
  createMockHeapSnapshotAggregate,
  createMockHeapSnapshotDiff,
  createMockHeapSnapshotEdge,
  createMockHeapSnapshotNode,
  createMockHeapSnapshotStats,
  createMockHeapSnapshotStaticData,
  createMockMcpContext,
  createMockMcpPage,
  createMockMcpWorker,
  createMockObjectInfo,
  createMockParsedArguments,
  createMockPuppeteerTarget,
  createMockServerConfig,
  createMockWebMCPTool,
  type MockMcpPage,
} from '../tests/mocks.js';
import {
  getMockRequest,
  getTextContent,
  stabilizeStructuredContent,
} from '../tests/utils.js';

import type {ParsedArguments} from './config/mcp-options.js';
import type {TargetUniverse} from './devtools/DevtoolsUtils.js';
import {ConsoleFormatter} from './formatters/ConsoleFormatter.js';
import type {McpContext} from './McpContext.js';
import {McpResponse} from './McpResponse.js';
import {
  parseRawTraceBuffer,
  traceResultIsSuccess,
  type TraceResult,
} from './processors/PerformanceTrace.js';
import {TextSnapshot} from './TextSnapshot.js';
import {DevTools, TargetType} from './third_party/browser.js';
import {
  closePage,
  listPages,
  navigatePage,
  newPage,
  selectPage,
} from './tools/pages.js';
import type {TextSnapshotNode} from './types.js';
import {parseByteSizeRange} from './utils/bytes.js';

describe('McpResponse', () => {
  it('truncates a long page title without splitting a surrogate pair', async () => {
    // The 50 code unit limit leaves 47 for the title; the emoji sits at 46-47.
    const title = 'A'.repeat(46) + '\u{1F600}' + 'B'.repeat(10);
    const page = createMockMcpPage();
    Object.defineProperty(page, 'id', {value: 1});
    page.url.returns('https://example.com/emoji');
    page.getTitle.returns(title);
    const context = createMockMcpContext({selectedPage: page});
    context.getPages.returns([page]);
    context.isPageSelected.returns(true);
    const response = new McpResponse(createMockServerConfig());
    response.setIncludePages(true);

    const result = await response.handle(context);

    assert.ok(
      getTextContent(result.content[0]).includes(
        `1: ${'A'.repeat(46)}... (https://example.com/emoji)`,
      ),
      getTextContent(result.content[0]),
    );
    assert.doesNotMatch(JSON.stringify(result), /\\ud83d/i);
  });

  it('reports only pages opened by the attached action', async () => {
    const openedTarget = createMockPuppeteerTarget({
      url: 'https://example.com/opened',
      title: 'Opened page',
    });
    const openedPage = createMockMcpPage({target: openedTarget});
    const unrelatedPage = createMockMcpPage();
    Object.defineProperty(openedPage, 'id', {value: 2});
    openedPage.url.returns('https://example.com/opened');
    openedPage.getTitle.returns('Opened page');
    Object.defineProperty(unrelatedPage, 'id', {value: 3});
    unrelatedPage.url.returns('https://example.com/unrelated');
    unrelatedPage.getTitle.returns('Unrelated page');

    const context = createMockMcpContext();
    const targetInfo = openedTarget._getTargetInfo();
    context.getTargetInfos.resolves(
      new Map([[targetInfo.targetId, targetInfo]]),
    );
    context.getPages.returns([openedPage, unrelatedPage]);
    context.isPageSelected.returns(false);
    const response = new McpResponse(createMockServerConfig());
    response.attachWaitForResult({
      openedPages: new Set([openedPage.target]),
    });

    const result = await response.handle(context);

    sinon.assert.calledOnceWithExactly(context.createPagesSnapshot);
    sinon.assert.calledOnceWithExactly(context.getTargetInfos);
    sinon.assert.calledOnceWithExactly(openedPage.getTitle, targetInfo);
    assert.match(
      getTextContent(result.content[0]),
      /## Opened pages\n2: Opened page \(https:\/\/example\.com\/opened\)/,
    );
    assert.ok(!getTextContent(result.content[0]).includes('Unrelated page'));
    assert.deepStrictEqual(result.structuredContent, {
      openedPages: [
        {
          id: 2,
          url: 'https://example.com/opened',
          title: 'Opened page',
          selected: false,
        },
      ],
    });
  });

  it('renders [unloaded] and unloaded: true only for unloaded tabs', async () => {
    const loadedTarget = createMockPuppeteerTarget({
      type: TargetType.TAB,
      url: 'https://example.com/loaded',
      title: 'Loaded',
    });
    const unloadedTarget = createMockPuppeteerTarget({
      type: TargetType.TAB,
      url: 'https://example.com/unloaded',
      title: 'Unloaded',
      isUnloaded: true,
    });
    const loadedPage = createMockMcpPage({id: 1, target: loadedTarget});
    loadedPage.url.returns('https://example.com/loaded');
    loadedPage.getTitle.returns('Loaded');
    const unloadedPage = createMockMcpPage({id: 2, target: unloadedTarget});
    unloadedPage.url.returns('https://example.com/unloaded');
    unloadedPage.getTitle.returns('Unloaded');

    const context = createMockMcpContext({selectedPage: loadedPage});
    context.getPages.returns([loadedPage, unloadedPage]);
    context.isPageSelected.callsFake(p => p === loadedPage);
    const response = new McpResponse(createMockServerConfig());
    response.setIncludePages(true);

    const result = await response.handle(context);
    const text = getTextContent(result.content[0]);

    assert.ok(
      text.includes('1: Loaded (https://example.com/loaded) [selected]'),
      text,
    );
    assert.ok(
      !text.includes(
        '1: Loaded (https://example.com/loaded) [selected] [unloaded]',
      ),
      text,
    );
    assert.ok(
      text.includes('2: Unloaded (https://example.com/unloaded) [unloaded]'),
      text,
    );
    assert.deepStrictEqual(result.structuredContent, {
      pages: [
        {
          id: 1,
          url: 'https://example.com/loaded',
          title: 'Loaded',
          selected: true,
        },
        {
          id: 2,
          url: 'https://example.com/unloaded',
          title: 'Unloaded',
          selected: false,
          unloaded: true,
        },
      ],
    });
  });

  it('skips page-bound tool discovery when the selected page is unloaded', async () => {
    const unloadedTarget = createMockPuppeteerTarget({
      type: TargetType.TAB,
      url: 'https://example.com/unloaded',
      isUnloaded: true,
    });
    const unloadedPage = createMockMcpPage({id: 1, target: unloadedTarget});
    unloadedPage.url.returns('https://example.com/unloaded');

    const context = createMockMcpContext({selectedPage: unloadedPage});
    context.getPages.returns([unloadedPage]);
    context.isPageSelected.returns(true);
    const response = new McpResponse(
      createMockServerConfig({
        categoryExperimentalThirdParty: true,
        categoryExperimentalWebmcp: true,
      }),
    );
    response.setIncludePages(true);
    response.setListThirdPartyDeveloperTools();
    response.setListWebMcpTools();

    const result = await response.handle(context);

    sinon.assert.notCalled(unloadedPage.discoverThirdPartyDeveloperTools);
    sinon.assert.notCalled(unloadedPage.getWebMcpTools);
    assert.ok(
      getTextContent(result.content[0]).includes(
        '1: https://example.com/unloaded [selected] [unloaded]',
      ),
    );
  });

  it('skips console error collection when the page is discarded during a tool call', async () => {
    const target = createMockPuppeteerTarget({
      type: TargetType.TAB,
      url: 'https://example.com',
    });
    const page = createMockMcpPage({id: 1, target});
    const context = createMockMcpContext({selectedPage: page});
    const response = new McpResponse(createMockServerConfig());
    response.includeConsoleErrorsFrom(page);

    target.isUnloaded.returns(true);
    page.getConsoleDataAfter.throws(
      new Error('McpPage (id=1) is not initialized. Call init() first.'),
    );

    const result = await response.handle(context);

    sinon.assert.notCalled(page.getConsoleDataAfter);
    assert.ok(!('consoleErrors' in result.structuredContent));
  });

  it('reports a same-document navigation by the attached action', async () => {
    const response = new McpResponse(createMockServerConfig());
    response.attachWaitForResult({
      navigatedToUrl: 'https://example.com/#top',
      sameDocument: true,
    });

    const result = await response.handle(createMockMcpContext());

    assert.ok(
      getTextContent(result.content[0]).includes(
        'Page navigated to https://example.com/#top within the same document.',
      ),
    );
    assert.deepStrictEqual(result.structuredContent, {
      navigatedToUrl: 'https://example.com/#top',
      sameDocument: true,
    });
  });

  it('reports a page load by the attached action', async () => {
    const response = new McpResponse(createMockServerConfig());
    response.attachWaitForResult({
      navigatedToUrl: 'https://example.com/next',
      sameDocument: false,
    });

    const result = await response.handle(createMockMcpContext());

    assert.ok(
      getTextContent(result.content[0]).includes(
        'Page navigated to https://example.com/next.',
      ),
    );
    assert.deepStrictEqual(result.structuredContent, {
      navigatedToUrl: 'https://example.com/next',
      sameDocument: false,
    });
  });

  it('forwards the snapshot selector and verbosity to TextSnapshot.create', async () => {
    const page = createMockMcpPage();
    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.includeSnapshot({selector: '#component', verbose: true});
    const error = new Error('snapshot failed');
    const create = sinon.stub(TextSnapshot, 'create').rejects(error);
    await assert.rejects(response.handle(createMockMcpContext()), error);
    sinon.assert.calledOnceWithExactly(create, page, {
      selector: '#component',
      verbose: true,
      devtoolsData: undefined,
    });
  });

  it('forwards rootUid to TextSnapshot.create', async () => {
    const page = createMockMcpPage();
    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.includeSnapshot({rootUid: '1_5'});
    const error = new Error('snapshot failed');
    const create = sinon.stub(TextSnapshot, 'create').rejects(error);
    await assert.rejects(response.handle(createMockMcpContext()), error);
    sinon.assert.calledOnceWithExactly(create, page, {
      rootUid: '1_5',
      verbose: undefined,
      devtoolsData: undefined,
    });
  });

  it('forwards includePreservedRequests to page.getNetworkRequests', async () => {
    const {page, context} = createHandlerMocks();
    page.emulationSettings = {};
    page.getNetworkRequests.returns([]);

    const responseWithPreserved = new McpResponse(createMockServerConfig());
    responseWithPreserved.setPage(page);
    responseWithPreserved.setIncludeNetworkRequests(true, {
      includePreservedRequests: true,
    });
    await responseWithPreserved.handle(context);

    sinon.assert.calledOnceWithExactly(page.getNetworkRequests, true);

    const responseDefault = new McpResponse(createMockServerConfig());
    responseDefault.setPage(page);
    responseDefault.setIncludeNetworkRequests(true);
    await responseDefault.handle(context);

    sinon.assert.calledWithExactly(
      page.getNetworkRequests.secondCall,
      undefined,
    );
  });

  describe('console errors of a handed over page', () => {
    const heading = '## Console errors during this call';

    function createHandedOverPage(
      messages: Array<ReturnType<typeof createMockConsoleMessage>>,
      universe?: TargetUniverse,
    ) {
      const page = createMockMcpPage();
      page.getConsoleDataAfter.returns(messages);
      sinon.stub(page, 'devtoolsUniverse').get(() => universe);
      return {
        page,
        context: createMockMcpContext({selectedPage: page}),
        response: new McpResponse(createMockServerConfig()),
      };
    }

    function createErrors(...texts: string[]) {
      return texts.map(text => createMockConsoleMessage({type: 'error', text}));
    }

    it('lists the errors after the message id read at the hand-over', async () => {
      const {page, context, response} = createHandedOverPage([
        createMockConsoleMessage({type: 'warn', text: 'warned after'}),
        ...createErrors('logged after'),
      ]);
      page.getLatestConsoleMessageId.returns(7);
      response.includeConsoleErrorsFrom(page);
      page.getLatestConsoleMessageId.returns(9);

      const {content} = await response.handle(context);

      sinon.assert.calledOnceWithExactly(page.getConsoleDataAfter, 7);
      const text = getTextContent(content[0]);
      assert.ok(text.includes(heading));
      assert.ok(text.includes('logged after'));
      assert.ok(!text.includes('warned after'));
    });

    it('lists the first errors and points to the rest', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors(
          ...Array.from(
            {length: 12},
            (_, i) => `error ${String(i).padStart(2, '0')}`,
          ),
        ),
      );
      response.includeConsoleErrorsFrom(page);

      const {content} = await response.handle(context);

      const text = getTextContent(content[0]);
      assert.ok(text.includes('error 09'));
      assert.ok(!text.includes('error 10'));
      assert.ok(text.includes('2 more not shown.'));
    });

    it('lists ten errors without a pointer to the rest', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors(...Array.from({length: 10}, (_, i) => `error ${i}`)),
      );
      response.includeConsoleErrorsFrom(page);

      const {content} = await response.handle(context);

      const text = getTextContent(content[0]);
      assert.ok(text.includes('error 9'));
      assert.ok(!text.includes('more not shown'));
    });

    it('counts a repeated error once toward the cap', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors(...Array.from({length: 12}, () => 'thrown in a loop')),
      );
      response.includeConsoleErrorsFrom(page);

      const {content, structuredContent} = await response.handle(context);

      assert.ok('consoleErrors' in structuredContent);
      assert.ok(Array.isArray(structuredContent.consoleErrors));
      assert.strictEqual(structuredContent.consoleErrors.length, 1);
      assert.ok(!getTextContent(content[0]).includes('more not shown'));
    });

    it('leaves the section out when there are none', async () => {
      const {page, context, response} = createHandedOverPage([]);
      response.includeConsoleErrorsFrom(page);

      const {content} = await response.handle(context);

      assert.ok(!getTextContent(content[0]).includes(heading));
    });

    it('lists the errors next to the error of a tool that threw', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors('thrown in a timer'),
      );
      response.includeConsoleErrorsFrom(page);
      response.setError(new Error('thrown by the function'));

      const {content} = await response.handle(context);

      const text = getTextContent(content[0]);
      assert.ok(text.includes('thrown by the function'));
      assert.ok(text.includes(heading));
      assert.ok(text.includes('thrown in a timer'));
    });

    it('formats the errors with the DevTools universe of the handed over page', async () => {
      const universe: TargetUniverse = {
        universe: sinon.createStubInstance(
          DevTools.Foundation.Universe.Universe,
        ),
        target: sinon.createStubInstance(DevTools.Target),
        session: createMockCDPSession(),
      };
      const [message] = createErrors('logged after');
      const {page, context, response} = createHandedOverPage(
        [message],
        universe,
      );
      const formatter = await ConsoleFormatter.from(message, {
        id: -1,
        fetchDetailedData: false,
      });
      const from = sinon.stub(ConsoleFormatter, 'from').resolves(formatter);
      response.includeConsoleErrorsFrom(page);

      await response.handle(context);

      sinon.assert.calledOnceWithExactly(from, message, {
        id: -1,
        fetchDetailedData: false,
        fetchStackTrace: undefined,
        includeTopStackFrame: true,
        devTools: universe,
      });
    });

    it('keeps the listing of a tool that lists console messages', async () => {
      const messages = createErrors('logged after');
      const {page, context, response} = createHandedOverPage(messages);
      page.getConsoleData.returns(messages);
      response.setPage(page);
      response.setIncludeConsoleData(true);
      response.includeConsoleErrorsFrom(page);

      const {content} = await response.handle(context);

      sinon.assert.notCalled(page.getConsoleDataAfter);
      const text = getTextContent(content[0]);
      assert.ok(text.includes('## Console messages'));
      assert.ok(!text.includes(heading));
    });

    it('leaves the errors out next to a single attached message', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors('logged after'),
      );
      const [attached] = createErrors('logged before');
      page.getConsoleMessageById.returns(attached);
      response.setPage(page);
      response.attachConsoleMessage(1);
      response.includeConsoleErrorsFrom(page);

      const {content} = await response.handle(context);

      sinon.assert.notCalled(page.getConsoleDataAfter);
      const text = getTextContent(content[0]);
      assert.ok(text.includes('logged before'));
      assert.ok(!text.includes(heading));
    });

    it('keeps the pagination of the list the tool asked for', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors('logged after'),
      );
      page.getNetworkRequests.returns([
        getMockRequest({stableId: 1}),
        getMockRequest({stableId: 2}),
      ]);
      response.setPage(page);
      response.setIncludeNetworkRequests(true, {pageSize: 1});
      response.includeConsoleErrorsFrom(page);

      const {content, structuredContent} = await response.handle(context);

      assert.ok(getTextContent(content[0]).includes('logged after'));
      assert.ok('consoleErrors' in structuredContent);
      assert.ok(Array.isArray(structuredContent.consoleErrors));
      assert.strictEqual(structuredContent.consoleErrors.length, 1);
      assert.ok('pagination' in structuredContent);
      assert.deepStrictEqual(structuredContent.pagination, {
        currentPage: 0,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
        startIndex: 0,
        endIndex: 1,
        invalidPage: false,
      });
    });

    it('leaves out the errors of a page closed meanwhile', async () => {
      const {page, context, response} = createHandedOverPage(
        createErrors('logged before closing'),
      );
      response.includeConsoleErrorsFrom(page);
      page.isClosed.callsFake(() => true);

      const {content} = await response.handle(context);

      sinon.assert.notCalled(page.getConsoleDataAfter);
      assert.ok(!getTextContent(content[0]).includes(heading));
    });
  });

  it('reads an attached message from the service worker when serviceWorkerId is set', async () => {
    const page = createMockMcpPage();
    const context = createMockMcpContext({selectedPage: page});
    const message = createMockConsoleMessage({
      type: 'log',
      text: 'logged by the service worker',
    });
    context.getServiceWorkerConsoleMessageById.returns(message);
    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.attachConsoleMessage(2, {serviceWorkerId: 'sw-1'});

    const {content} = await response.handle(context);

    sinon.assert.calledOnceWithExactly(
      context.getServiceWorkerConsoleMessageById,
      'sw-1',
      2,
    );
    sinon.assert.notCalled(page.getConsoleMessageById);
    assert.ok(
      getTextContent(content[0]).includes('logged by the service worker'),
    );
  });

  it('reads an attached network request from the service worker when serviceWorkerId is set', async () => {
    const page = createMockMcpPage();
    const context = createMockMcpContext({selectedPage: page});
    context.getServiceWorkerNetworkRequestById.returns(
      getMockRequest({url: 'https://sw.example/data.json', stableId: 3}),
    );
    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.attachNetworkRequest(3, {serviceWorkerId: 'sw-1'});

    const {content} = await response.handle(context);

    sinon.assert.calledOnceWithExactly(
      context.getServiceWorkerNetworkRequestById,
      'sw-1',
      3,
    );
    sinon.assert.notCalled(page.getNetworkRequestById);
    assert.ok(
      getTextContent(content[0]).includes('https://sw.example/data.json'),
    );
  });

  it('lists network requests from the service worker when serviceWorkerId is set', async () => {
    const page = createMockMcpPage();
    const context = createMockMcpContext({selectedPage: page});
    context.getServiceWorkerNetworkData.returns([
      getMockRequest({url: 'https://sw.example/data.json', stableId: 1}),
    ]);
    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.setIncludeNetworkRequests(true, {serviceWorkerId: 'sw-1'});

    const {content} = await response.handle(context);

    sinon.assert.calledOnceWithExactly(
      context.getServiceWorkerNetworkData,
      'sw-1',
    );
    sinon.assert.notCalled(page.getNetworkRequests);
    assert.ok(
      getTextContent(content[0]).includes('https://sw.example/data.json'),
    );
  });
});

describe('McpResponse network pagination', () => {
  describe('trace custom tracks', () => {
    async function parseSyntheticTrace(
      includeCustomTrack: boolean,
    ): Promise<TraceResult> {
      const events: unknown[] = [
        {
          cat: 'disabled-by-default-devtools.timeline',
          name: 'TracingStartedInBrowser',
          ph: 'I',
          pid: 1,
          tid: 1,
          ts: 1_000_000,
          args: {
            data: {
              frameTreeNodeId: 1,
              persistentIds: true,
              frames: [
                {
                  frame: 'FRAME_1',
                  name: '',
                  processId: 2,
                  url: 'https://example.com/',
                  isOutermostMainFrame: true,
                  isInPrimaryMainFrame: true,
                },
              ],
            },
          },
        },
        {
          cat: '__metadata',
          name: 'thread_name',
          ph: 'M',
          pid: 2,
          tid: 2,
          ts: 0,
          args: {name: 'CrRendererMain'},
        },
        {
          cat: 'toplevel',
          name: 'RunTask',
          ph: 'X',
          pid: 2,
          tid: 2,
          ts: 1_000_000,
          dur: 5_000,
          args: {},
        },
      ];
      if (includeCustomTrack) {
        events.push({
          cat: 'devtools.timeline',
          name: 'TimeStamp',
          ph: 'I',
          pid: 2,
          tid: 2,
          ts: 1_001_000,
          args: {
            data: {
              message: 'Render',
              start: 1_001_000,
              end: 1_002_000,
              track: 'Runtime',
              trackGroup: 'Wiz',
              devtools: JSON.stringify({Operation: 'render'}),
            },
          },
        });
      }
      const result = await parseRawTraceBuffer(
        new TextEncoder().encode(JSON.stringify(events)),
      );
      if (!traceResultIsSuccess(result)) {
        assert.fail(`Unexpected synthetic trace parse error: ${result.error}`);
      }
      return result;
    }

    it('attaches formatted custom track markdown string on success', async () => {
      const traceWithCustomTrack = await parseSyntheticTrace(true);
      const response = new McpResponse(createMockServerConfig());
      response.attachTraceCustomTrack(traceWithCustomTrack, {
        trackName: 'Runtime',
      });

      const {content, structuredContent} = await response.handle(
        createMockMcpContext(),
      );

      const text = getTextContent(content[0]);
      assert.ok(text.includes('# Track Group: Wiz'));
      assert.ok(text.includes('## Track: Runtime (1 entry)'));
      assert.ok(text.includes('Operation: "render"'));
      assert.deepStrictEqual(structuredContent, {
        traceCustomTrack: text,
      });
    });

    it('attaches error string on failure', async () => {
      const traceWithoutCustomTrack = await parseSyntheticTrace(false);
      const response = new McpResponse(createMockServerConfig());
      response.attachTraceCustomTrack(traceWithoutCustomTrack, {
        trackName: 'Runtime',
      });

      const {content, structuredContent} = await response.handle(
        createMockMcpContext(),
      );

      const expectedError = 'No custom tracks were recorded in this trace.';
      assert.strictEqual(getTextContent(content[0]), expectedError);
      assert.deepStrictEqual(structuredContent, {
        error: expectedError,
      });
    });
  });
});

describe('extensions', () => {
  it('lists extensions', async t => {
    const context = createMockMcpContext();
    context.listExtensions.resolves(new Map());

    const emptyResponse = new McpResponse(createMockServerConfig());
    emptyResponse.setListExtensions();
    const emptyResult = await emptyResponse.handle(context);
    const emptyText = getTextContent(emptyResult.content[0]);
    assert.ok(
      emptyText.includes('No unpacked extensions found.'),
      'Should show message for empty extensions',
    );
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(emptyResult.structuredContent)),
      {extensions: []},
    );

    context.listExtensions.resolves(
      new Map([
        [
          'id1',
          createMockExtension({
            id: 'id1',
            name: 'Extension 1',
            version: '1.0',
            enabled: true,
            path: '/path/to/ext1',
          }),
        ],
        [
          'id2',
          createMockExtension({
            id: 'id2',
            name: 'Extension 2',
            version: '2.0',
            enabled: false,
            path: '/path/to/ext2',
          }),
        ],
      ]),
    );
    const response = new McpResponse(createMockServerConfig());
    response.setListExtensions();
    const {content, structuredContent} = await response.handle(context);

    t.assert.snapshot(getTextContent(content[0]));
    t.assert.snapshot(stabilizeStructuredContent(structuredContent));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(structuredContent)), {
      extensions: [
        {
          id: 'id1',
          name: 'Extension 1',
          version: '1.0',
          enabled: true,
          path: '/path/to/ext1',
        },
        {
          id: 'id2',
          name: 'Extension 2',
          version: '2.0',
          enabled: false,
          path: '/path/to/ext2',
        },
      ],
    });
  });
});

describe('third-party developer tools', () => {
  it('lists third-party developer tools', async t => {
    const args = createMockParsedArguments({
      categoryExperimentalThirdParty: true,
    });
    const page = createMockMcpPage();
    page.discoverThirdPartyDeveloperTools.resolves([
      {
        name: 'My Tool Group',
        description: 'A group of tools',
        tools: [
          {
            name: 'myTool',
            description: 'Does something',
            inputSchema: {
              type: 'object',
              properties: {
                foo: {type: 'string'},
              },
            },
          },
        ],
      },
    ]);
    const context = createMockMcpContext({selectedPage: page});
    const response = new McpResponse(createMockServerConfig(args));
    response.setPage(page);
    response.setListThirdPartyDeveloperTools();

    const {content, structuredContent} = await response.handle(context);
    const responseText = getTextContent(content[0]);
    t.assert.snapshot(responseText);
    assert.ok(
      responseText.includes('inputSchema={"type":"object"'),
      'Response should include inputSchema',
    );
    t.assert.snapshot(stabilizeStructuredContent(structuredContent));
  });

  it('lists no third-party developer tools if there are none', async t => {
    const response = new McpResponse(
      createMockServerConfig({categoryExperimentalThirdParty: true}),
    );
    const page = createMockMcpPage();
    page.discoverThirdPartyDeveloperTools.resolves([]);
    response.setPage(page);
    response.setListThirdPartyDeveloperTools();

    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const firstContent = content[0];
    assert.ok(firstContent);
    t.assert.snapshot(getTextContent(firstContent));
    t.assert.snapshot(stabilizeStructuredContent(structuredContent));
  });

  it('ignores errors during passive third-party developer tool discovery', async () => {
    const response = new McpResponse(
      createMockServerConfig({categoryExperimentalThirdParty: true}),
    );
    const page = createMockMcpPage({id: 1});
    page.url.returns('https://example.com');
    page.discoverThirdPartyDeveloperTools.rejects(
      new Error(
        'Execution context was destroyed, most likely because of a navigation.',
      ),
    );
    response.setPage(page);
    response.setIncludePages(true);
    response.setListThirdPartyDeveloperTools({ignoreErrors: true});

    const context = createMockMcpContext({selectedPage: page});
    context.getPages.returns([page]);
    context.isPageSelected.returns(true);

    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    sinon.assert.calledOnceWithExactly(page.discoverThirdPartyDeveloperTools);
    assert.ok(text.includes('1: https://example.com [selected]'));
    assert.ok(!text.includes('## Third-party developer tools'));
    assert.ok(!('thirdPartyDeveloperTools' in structuredContent));
  });

  it('propagates errors during explicit third-party developer tool discovery', async () => {
    const response = new McpResponse(
      createMockServerConfig({categoryExperimentalThirdParty: true}),
    );
    const page = createMockMcpPage({id: 1});
    page.discoverThirdPartyDeveloperTools.rejects(
      new Error(
        'Execution context was destroyed, most likely because of a navigation.',
      ),
    );
    response.setPage(page);
    response.setListThirdPartyDeveloperTools();

    const context = createMockMcpContext({selectedPage: page});

    await assert.rejects(
      response.handle(context),
      /Execution context was destroyed/,
    );
  });

  async function testIncludesThirdPartyDeveloperTools(
    handlerAction: (
      response: McpResponse,
      context: McpContext,
      args: ParsedArguments,
      page: MockMcpPage,
    ) => Promise<void>,
    toolName: string,
  ) {
    const args = createMockParsedArguments({
      categoryExperimentalThirdParty: true,
    });
    const page = createMockMcpPage();
    Object.defineProperty(page, 'id', {value: 1});
    page.url.returns('about:blank');
    page.discoverThirdPartyDeveloperTools.resolves([
      {
        name: 'Tool group name',
        description: 'Test tools',
        tools: [
          {
            name: '3pDeveloperTool',
            description: 'A test tool',
            inputSchema: {
              type: 'object',
              properties: {},
            },
          },
        ],
      },
    ]);
    const context = createMockMcpContext({selectedPage: page});
    context.getPages.returns([page]);
    context.getPageById.withArgs(1).returns(page);
    context.newPage.resolves(page);
    const response = new McpResponse(createMockServerConfig(args));

    await handlerAction(response, context, args, page);

    const {content} = await response.handle(context);
    const responseText = getTextContent(content[0]);
    assert.ok(
      responseText.includes('3pDeveloperTool'),
      `Should include third-party developer tool name in the ${toolName} response`,
    );
  }

  it('includes third-party developer tools in list_pages response', async () => {
    await testIncludesThirdPartyDeveloperTools(
      async (response, context, args) => {
        const listPagesDef = listPages(args);
        await listPagesDef.handler({params: {}}, response, context);
      },
      'list_pages',
    );
  });

  it('includes third-party developer tools in select_page response', async () => {
    await testIncludesThirdPartyDeveloperTools(
      async (response, context, args, page) => {
        await selectPage(args).handler(
          {params: {pageId: page.id}},
          response,
          context,
        );
      },
      'select_page',
    );
  });

  it('includes third-party developer tools in close_page response', async () => {
    await testIncludesThirdPartyDeveloperTools(
      async (response, context, args, page) => {
        await closePage(args).handler(
          {params: {pageId: page.id}},
          response,
          context,
        );
      },
      'close_page',
    );
  });

  it('includes third-party developer tools in navigate_page response', async () => {
    await testIncludesThirdPartyDeveloperTools(
      async (response, context, args, page) => {
        response.setPage(page);
        await navigatePage(args).handler(
          {
            params: {type: 'url', url: 'about:blank'},
            page,
          },
          response,
          context,
        );
      },
      'navigate_page',
    );
  });

  it('includes third-party developer tools in new_page response', async () => {
    await testIncludesThirdPartyDeveloperTools(
      async (response, context, args) => {
        await newPage(args).handler(
          {
            params: {url: 'about:blank'},
          },
          response,
          context,
        );
      },
      'new_page',
    );
  });
});

describe('webmcp', () => {
  async function testIncludesWebmcpTools(
    t: it.TestContext,
    parseArguments: Partial<ParsedArguments>,
    handlerAction: (
      response: McpResponse,
      context: McpContext,
      args: ParsedArguments,
      page: MockMcpPage,
    ) => Promise<void>,
  ) {
    const args = createMockParsedArguments(parseArguments);
    const page = createMockMcpPage();
    Object.defineProperty(page, 'id', {value: 1});
    page.url.returns('about:blank');
    page.getTitle.returns('My test page');
    page.getWebMcpTools.returns([
      createMockWebMCPTool({
        name: 'test_tool',
        description: 'A test tool',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      }),
    ]);
    const context = createMockMcpContext({selectedPage: page});
    context.getPages.returns([page]);
    context.isPageSelected.returns(true);
    context.getPageById.withArgs(1).returns(page);
    const response = new McpResponse(createMockServerConfig(args));

    await handlerAction(response, context, args, page);

    const {content, structuredContent} = await response.handle(context);
    assert.ok(getTextContent(content[0]));
    t.assert.snapshot(getTextContent(content[0]));
    t.assert.snapshot(stabilizeStructuredContent(structuredContent));
  }

  it('includes webmcp tools in list_pages response', async t => {
    await testIncludesWebmcpTools(
      t,
      {categoryExperimentalWebmcp: true},
      async (response, context, args) => {
        await listPages(args).handler({params: {}}, response, context);
      },
    );
  });

  it('includes webmcp tools in select_page response', async t => {
    await testIncludesWebmcpTools(
      t,
      {categoryExperimentalWebmcp: true},
      async (response, context, args, page) => {
        await selectPage(args).handler(
          {params: {pageId: page.id}},
          response,
          context,
        );
      },
    );
  });

  it('includes webmcp tools in navigate_page response', async t => {
    await testIncludesWebmcpTools(
      t,
      {categoryExperimentalWebmcp: true},
      async (response, context, args, page) => {
        response.setPage(page);
        await navigatePage(args).handler(
          {
            params: {type: 'url', url: 'about:blank'},
            page,
          },
          response,
          context,
        );
      },
    );
  });

  it('list no webmcp tools if there are none', async t => {
    const args = createMockParsedArguments({
      categoryExperimentalWebmcp: true,
    });
    const page = createMockMcpPage();
    const context = createMockMcpContext({selectedPage: page});
    const response = new McpResponse(createMockServerConfig(args));
    response.setPage(page);
    response.setListWebMcpTools();

    const {content, structuredContent} = await response.handle(context);
    assert.ok(getTextContent(content[0]));
    t.assert.snapshot(getTextContent(content[0]));
    t.assert.snapshot(stabilizeStructuredContent(structuredContent));
  });

  it('list no webmcp tools if experimentalWebmcp is false', async t => {
    await testIncludesWebmcpTools(
      t,
      {categoryExperimentalWebmcp: false},
      async (response, context, args, page) => {
        response.setPage(page);
        await navigatePage(args).handler(
          {
            params: {type: 'url', url: 'about:blank'},
            page,
          },
          response,
          context,
        );
      },
    );
  });

  it('includes computed styles only on the first page of css styles', async () => {
    const context = createMockMcpContext();
    const mockStyles = createMockCSSMatchedStyles({
      node: 'button#btn',
      nodeStyles: Array.from({length: 4}, (_, idx) =>
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('color', `color-${idx}`)],
          {rule: createMockCSSStyleRule(`.rule-${idx}`)},
        ),
      ),
    });
    const computedStyles = new Map([
      ['color', 'rgb(0, 0, 0)'],
      ['display', 'inline-block'],
      ['height', '32px'],
      ['width', '80px'],
    ]);
    const styles = {matchedStyles: mockStyles, computedStyles};

    const pageZeroResponse = new McpResponse(createMockServerConfig());
    pageZeroResponse.setIncludeCssStyles(styles, {
      uid: '1_1',
      pageSize: 2,
      pageIdx: 0,
    });
    const pageZeroResult = await pageZeroResponse.handle(context);
    const pageZeroText = getTextContent(pageZeroResult.content[0]);
    assert.ok(pageZeroText.includes('Showing 1-2 of 5 (Page 1 of 3).'));
    assert.ok(pageZeroText.includes('Computed styles:'));
    assert.ok(pageZeroText.includes('.rule-0'));
    assert.ok(!pageZeroText.includes('.rule-1'));

    const pageOneResponse = new McpResponse(createMockServerConfig());
    pageOneResponse.setIncludeCssStyles(styles, {
      uid: '1_1',
      pageSize: 2,
      pageIdx: 1,
    });
    const pageOneResult = await pageOneResponse.handle(context);
    const pageOneText = getTextContent(pageOneResult.content[0]);
    assert.ok(pageOneText.includes('Showing 3-4 of 5 (Page 2 of 3).'));
    assert.ok(!pageOneText.includes('Computed styles:'));
    assert.ok(pageOneText.includes('.rule-1'));
    assert.ok(pageOneText.includes('.rule-2'));

    const fallbackResponse = new McpResponse(createMockServerConfig());
    fallbackResponse.setIncludeCssStyles(styles, {
      uid: '1_1',
      pageSize: 2,
      pageIdx: 99,
    });
    const fallbackResult = await fallbackResponse.handle(context);
    assert.ok(
      getTextContent(fallbackResult.content[0]).includes('Computed styles:'),
    );
  });
});

describe('McpResponse heap snapshot formatting', () => {
  DevTools.I18n.DevToolsLocale.DevToolsLocale.instance({
    create: true,
    data: {
      navigatorLanguage: 'en-US',
      settingLanguage: 'en-US',
      lookupClosestDevToolsLocale: l => l,
    },
  });
  DevTools.I18n.i18n.registerLocaleDataForTest('en-US', {});

  it('formats stats, staticData, nativeContextSizes, and retainedByContextSummary', async () => {
    const response = new McpResponse(createMockServerConfig());
    const stats = createMockHeapSnapshotStats();
    const staticData = createMockHeapSnapshotStaticData();
    const nativeContextSizes = {
      nativeContexts: [
        {
          nodeId: 10,
          nodeIndex: 1,
          nodeName: 'system / NativeContext',
          attributedSize: 500,
          retainedSize: 1000,
          selfSize: 100,
        },
      ],
      sharedSize: 300,
      noAttributionSize: 400,
    };
    const retainedByContextSummary = {
      contextCount: 2,
      retainedByContextSize: 5000,
      retainedByContextCount: 10,
      notRetainedByContextSize: 1000,
      notRetainedByContextCount: 5,
      totalSize: 6000,
    };
    response.setHeapSnapshotStats(
      stats,
      staticData,
      nativeContextSizes,
      retainedByContextSummary,
    );
    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('## Heap Snapshot Data'));
    assert.ok(text.includes('Statistics: '));
    assert.ok(text.includes('Static Data: '));
    assert.ok(text.includes('### Native Contexts'));
    assert.ok(text.includes('system / NativeContext'));
    assert.ok(text.includes('### Retained by Context Summary'));
    assert.ok(text.includes('Context count: 2'));
    assert.ok(text.includes('Total size: '));

    const heapData: unknown = Reflect.get(structuredContent, 'heapSnapshot');
    assert.ok(heapData && typeof heapData === 'object');
    assert.deepStrictEqual(Reflect.get(heapData, 'stats'), stats);
    assert.deepStrictEqual(Reflect.get(heapData, 'staticData'), staticData);
    assert.deepStrictEqual(
      Reflect.get(heapData, 'nativeContextSizes'),
      nativeContextSizes,
    );
    assert.deepStrictEqual(
      Reflect.get(heapData, 'retainedByContextSummary'),
      retainedByContextSummary,
    );
  });

  it('formats aggregate data with shallow size and pagination summaries', async () => {
    const response = new McpResponse(createMockServerConfig());
    const aggregates = {
      aggregates: [
        createMockHeapSnapshotAggregate({
          id: 1,
          className: 'ObjectA',
          count: 10,
          selfSize: 100,
          retainedSize: 1000,
        }),
        createMockHeapSnapshotAggregate({
          id: 2,
          className: 'ObjectB',
          count: 5,
          selfSize: 50,
          retainedSize: 500,
        }),
      ],
      objectCount: 15,
      totalSelfSize: 150,
    };

    response.setHeapSnapshotAggregates(aggregates, {
      pageSize: 1,
      pageIdx: 0,
    });
    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('## Heap Snapshot Data'));
    assert.ok(text.includes('Objects: 15'));
    assert.ok(text.includes('Total shallow size: '));
    assert.ok(text.includes('Showing 1-1 of 2 (Page 1 of 2).'));
    assert.ok(text.includes('Next page: 1'));
    assert.ok(text.includes('ObjectA'));
    assert.ok(!text.includes('ObjectB'));

    const heapData: unknown = Reflect.get(structuredContent, 'heapSnapshot');
    assert.ok(heapData && typeof heapData === 'object');
    assert.deepStrictEqual(Reflect.get(heapData, 'aggregateStats'), {
      objectCount: 15,
      totalSelfSize: 150,
    });
    assert.deepStrictEqual(
      Reflect.get(structuredContent, 'heapSnapshotAggregates'),
      [aggregates.aggregates[0]],
    );
  });

  it('preserves provider order and formats pagination summaries', async () => {
    const response = new McpResponse(createMockServerConfig());
    const nodeLarge = createMockHeapSnapshotNode({
      id: 2,
      name: 'LargeNode',
      retainedSize: 500,
    });
    const nodeMedium = createMockHeapSnapshotNode({
      id: 3,
      name: 'MediumNode',
      retainedSize: 200,
    });
    const nodeSmall = createMockHeapSnapshotNode({
      id: 1,
      name: 'SmallNode',
      retainedSize: 100,
    });

    const itemsRange =
      new DevTools.HeapSnapshotModel.HeapSnapshotModel.ItemsRange(0, 3, 3, [
        nodeLarge,
        nodeMedium,
        nodeSmall,
      ]);

    response.setHeapSnapshotNodes(itemsRange, {
      pageSize: 2,
      pageIdx: 0,
    });

    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('Showing 1-2 of 3 (Page 1 of 2).'));
    assert.ok(text.includes('Next page: 1'));

    const largeIndex = text.indexOf('LargeNode');
    const mediumIndex = text.indexOf('MediumNode');
    assert.notStrictEqual(largeIndex, -1, 'LargeNode should be present');
    assert.notStrictEqual(mediumIndex, -1, 'MediumNode should be present');
    assert.ok(
      largeIndex < mediumIndex,
      'LargeNode should precede MediumNode according to provider order',
    );
    assert.ok(
      !text.includes('SmallNode'),
      'SmallNode should be on page 1, not page 0',
    );
  });

  it('preserves provider order in structured content and formatted text', async () => {
    const response = new McpResponse(createMockServerConfig());
    const nodes = [
      createMockHeapSnapshotNode({
        id: 1,
        name: 'Id1',
        selfSize: 10,
        retainedSize: 900,
      }),
      createMockHeapSnapshotNode({
        id: 2,
        name: 'Id2',
        selfSize: 900,
        retainedSize: 100,
      }),
      createMockHeapSnapshotNode({
        id: 3,
        name: 'Id3',
        selfSize: 100,
        retainedSize: 500,
      }),
    ];
    response.setHeapSnapshotNodes(
      new DevTools.HeapSnapshotModel.HeapSnapshotModel.ItemsRange(
        0,
        3,
        3,
        nodes,
      ),
    );

    const {content, structuredContent} = await response.handle(
      createMockMcpContext(),
    );

    assert.deepStrictEqual(
      Reflect.get(structuredContent, 'heapSnapshotNodes'),
      nodes,
    );
    const text = getTextContent(content[0]);
    const positions = nodes.map(node => text.indexOf(node.name));
    assert.ok(positions.every(position => position >= 0));
    assert.deepStrictEqual(
      positions,
      [...positions].sort((a, b) => a - b),
    );
  });

  it('formats edge nodes correctly', async () => {
    const response = new McpResponse(createMockServerConfig());
    const edge = createMockHeapSnapshotEdge({
      name: 'myProp',
      type: 'property',
      node: createMockHeapSnapshotNode({id: 42, name: 'TargetNode'}),
    });

    const itemsRange =
      new DevTools.HeapSnapshotModel.HeapSnapshotModel.ItemsRange(0, 1, 1, [
        edge,
      ]);

    response.setHeapSnapshotNodes(itemsRange);
    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('name,type,nodeId,nodeName,selfSize,retainedSize'));
    assert.ok(text.includes('myProp,property,42,TargetNode'));
  });

  it('formats retaining paths with truncation note when limits are reached', async () => {
    const response = new McpResponse(createMockServerConfig());
    const retainingPaths = {
      paths: [
        {
          edgeIndex: 0,
          edgeName: 'ref',
          edgeType: 'property',
          nodeId: 10,
          nodeIndex: 1,
          nodeName: 'ParentClass',
          distance: 1,
          children: [],
        },
      ],
      limitsReached: {
        depth: true,
        nodes: false,
        siblings: false,
      },
    };

    response.setHeapSnapshotRetainingPaths(retainingPaths);
    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Retaining Paths'));
    assert.ok(
      text.includes('<- @10 ParentClass via property ref (distance: 1)'),
    );
    assert.ok(
      text.includes(
        'Note: results are truncated, the following limits were reached: depth.',
      ),
    );
  });

  it('formats empty retaining paths with no paths message', async () => {
    const response = new McpResponse(createMockServerConfig());
    response.setHeapSnapshotRetainingPaths({
      paths: [],
      limitsReached: {depth: false, nodes: false, siblings: false},
    });
    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Retaining Paths'));
    assert.ok(text.includes('No retaining paths found.'));
  });

  it('formats dominator chain and handles empty dominators', async () => {
    const response = new McpResponse(createMockServerConfig());
    const dominators = [
      {
        nodeId: 10,
        nodeIndex: 1,
        nodeName: 'DomClass',
        retainedSize: 1000,
        selfSize: 100,
      },
    ];

    response.setHeapSnapshotDominators(dominators);
    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Dominator Chain'));
    assert.ok(text.includes('10,DomClass'));

    const emptyResponse = new McpResponse(createMockServerConfig());
    emptyResponse.setHeapSnapshotDominators([]);
    const emptyResult = await emptyResponse.handle(context);
    const emptyText = getTextContent(emptyResult.content[0]);
    assert.ok(emptyText.includes('### Dominator Chain'));
    assert.ok(emptyText.includes('No dominators found.'));
  });

  it('formats class diff summary and detailed diff headers', async () => {
    const response = new McpResponse(createMockServerConfig());
    response.setHeapSnapshotClassDiffs(createMockHeapSnapshotDiff());

    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Heap Snapshot Diff'));
    assert.ok(text.includes('TestClass'));

    const detailedResponse = new McpResponse(createMockServerConfig());
    const detailedDiff = createMockDetailedClassDiff();
    detailedResponse.setHeapSnapshotDetailedClassDiff(detailedDiff);

    const detailedResult = await detailedResponse.handle(context);
    const detailedText = getTextContent(detailedResult.content[0]);
    assert.ok(detailedText.includes('### Heap Snapshot Detailed Diff'));
    assert.ok(detailedText.includes('TestClass: # new: 1, # deleted: 0'));
  });

  it('paginates detailed class diff objects below the class header', async () => {
    const response = new McpResponse(createMockServerConfig());
    const objects = [
      createMockDiffObject({id: 101, change: 'added'}),
      createMockDiffObject({id: 102, change: 'added'}),
      createMockDiffObject({id: 201, change: 'deleted'}),
    ];
    const classDiff = createMockClassDiff({className: 'Leaky'});
    response.setHeapSnapshotDetailedClassDiff(
      createMockDetailedClassDiff({classDiff, objects}),
      {pageIdx: 1, pageSize: 2},
    );

    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('Leaky: # new: 1, # deleted: 0'));
    assert.ok(text.includes('Showing 3-3 of 3 (Page 2 of 2).'));
    assert.ok(text.includes('  - @201'));
    assert.ok(!text.includes('@101'));
    assert.ok(!text.includes('@102'));
    assert.deepStrictEqual(
      Reflect.get(structuredContent, 'heapSnapshotDetailedClassDiff'),
      {classDiff, objects: [objects[2]]},
    );
  });

  it('paginates class diff summary and keeps global indices', async () => {
    const response = new McpResponse(createMockServerConfig());
    const classDiffs = [
      createMockClassDiff({index: 0, className: 'ClassA'}),
      createMockClassDiff({index: 1, className: 'ClassB'}),
      createMockClassDiff({index: 2, className: 'ClassC'}),
    ];
    const totals = createMockClassDiffTotals({addedCount: 3, countDelta: 3});
    response.setHeapSnapshotClassDiffs(
      createMockHeapSnapshotDiff({classDiffs, totals}),
      {pageIdx: 1, pageSize: 2},
    );

    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('Showing 3-3 of 3 (Page 2 of 2).'));
    assert.ok(text.includes('Previous page: 0'));
    assert.ok(text.includes('Total: # new: 3, # deleted: 0, # delta: +3'));
    assert.ok(text.includes('\n2,ClassC,'));
    assert.ok(!text.includes('ClassA'));
    assert.ok(!text.includes('ClassB'));
    assert.deepStrictEqual(
      Reflect.get(structuredContent, 'heapSnapshotClassDiffs'),
      [classDiffs[2]],
    );
    const heapData: unknown = Reflect.get(structuredContent, 'heapSnapshot');
    assert.ok(heapData && typeof heapData === 'object');
    assert.deepStrictEqual(Reflect.get(heapData, 'classDiffStats'), totals);
  });

  it('truncates class diff names in compact format', async () => {
    const context = createMockMcpContext();
    const toonDiffResponse = new McpResponse(createMockServerConfig());
    toonDiffResponse.setHeapSnapshotClassDiffs(createMockHeapSnapshotDiff(), {
      maxNameLength: 4,
    });
    const toonDiffResult = await toonDiffResponse.handle(context, 'toon');
    const toonDiffText = getTextContent(toonDiffResult.content[0]);
    assert.ok(toonDiffText.includes('Test...'));

    const detailedDiff = createMockDetailedClassDiff();
    const toonDetailedResponse = new McpResponse(createMockServerConfig());
    toonDetailedResponse.setHeapSnapshotDetailedClassDiff(detailedDiff, {
      maxNameLength: 4,
    });
    const toonDetailedResult = await toonDetailedResponse.handle(
      context,
      'toon',
    );
    const toonDetailedText = getTextContent(toonDetailedResult.content[0]);
    assert.ok(toonDetailedText.includes('Test...'));
  });

  describe('duplicate string node IDs', () => {
    const nodes = Array.from({length: 2000}, (_, i) => ({
      id: i + 1,
      selfSize: 1,
      retainedSize: 1,
      distance: 1,
    }));
    const group = {
      value: 'duplicate',
      count: nodes.length,
      totalSelfSize: 2000,
      totalRetainedSize: 2000,
      nodes,
    };

    it('limits node IDs per group by default', async () => {
      const response = new McpResponse(createMockServerConfig());
      response.setHeapSnapshotDuplicateStrings([group]);
      const result = await response.handle(createMockMcpContext());
      const text = getTextContent(result.content[0]);
      assert.ok(text.includes('"duplicate",2000,'));
      assert.ok(text.includes('(+1990 omitted)'));
      assert.ok(!text.includes('@2000'));
      assert.deepStrictEqual(
        Reflect.get(result.structuredContent, 'heapSnapshotDuplicateStrings'),
        [{...group, nodes: nodes.slice(0, 10), omittedNodeIds: 1990}],
      );
    });

    it('returns all node IDs when the limit covers the group', async () => {
      const response = new McpResponse(createMockServerConfig());
      response.setHeapSnapshotDuplicateStrings([group], {maxNodeIds: 2000});
      const result = await response.handle(createMockMcpContext());
      const text = getTextContent(result.content[0]);
      assert.ok(text.includes('"duplicate",2000,'));
      assert.ok(text.includes('@2000'));
      assert.ok(!text.includes('omitted'));
      assert.deepStrictEqual(
        Reflect.get(result.structuredContent, 'heapSnapshotDuplicateStrings'),
        [{...group, omittedNodeIds: 0}],
      );
    });
  });

  it('formats duplicate strings with pagination and object details', async () => {
    const response = new McpResponse(createMockServerConfig());
    const duplicateStrings = [
      {
        value: 'duplicated-string-value',
        count: 5,
        totalSelfSize: 100,
        totalRetainedSize: 500,
        nodes: [
          {id: 10, selfSize: 50, retainedSize: 250, distance: 1},
          {id: 20, selfSize: 50, retainedSize: 250, distance: 2},
        ],
      },
    ];
    response.setHeapSnapshotDuplicateStrings(duplicateStrings, {
      pageSize: 1,
      pageIdx: 0,
    });

    const context = createMockMcpContext();
    const {content} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Duplicate Strings'));
    assert.ok(text.includes('duplicated-string-value'));
    assert.ok(text.includes('Showing 1-1 of 1 (Page 1 of 1).'));

    const objectInfoResponse = new McpResponse(createMockServerConfig());
    const objectInfo = createMockObjectInfo();
    objectInfoResponse.setHeapSnapshotObjectDetails(objectInfo);

    const objectResult = await objectInfoResponse.handle(context);
    const objectText = getTextContent(objectResult.content[0]);
    assert.ok(objectText.includes('### Object Details'));
    assert.ok(objectText.includes('id: @1'));
    assert.ok(objectText.includes('name: Object'));
  });

  it('truncates object details name in compact format', async () => {
    const context = createMockMcpContext();
    const toonResponse = new McpResponse(createMockServerConfig());
    const longNameObjectInfo = {
      ...createMockObjectInfo(),
      name: 'Object_' + 'x'.repeat(150),
    };
    toonResponse.setHeapSnapshotObjectDetails(longNameObjectInfo, {
      maxNameLength: 10,
    });

    const toonResult = await toonResponse.handle(context, 'toon');
    const toonText = getTextContent(toonResult.content[0]);
    assert.ok(toonText.includes('### Object Details'));
    assert.ok(toonText.includes('Object_xxx...'));
  });

  it('renders the context field usage section for the filtered contexts', async () => {
    const response = new McpResponse(createMockServerConfig());
    response.setHeapSnapshotContextAnalysis(createMockContextAnalysisResult(), {
      retainedSize: parseByteSizeRange('1000'),
    });

    const context = createMockMcpContext();
    const {content, structuredContent} = await response.handle(context);
    const text = getTextContent(content[0]);

    assert.ok(text.includes('### Context Analysis'));
    assert.ok(text.includes('Showing 1-2 of 2 (Page 1 of 1).'));
    assert.ok(text.includes('Context @101'));
    assert.ok(text.includes('Context @111'));
    assert.ok(!text.includes('Context @102'));
    assert.ok('heapSnapshotContextAnalysis' in structuredContent);
  });

  describe('extension service workers', () => {
    it('lists only service workers, excluding dedicated and shared workers', async () => {
      const response = new McpResponse(createMockServerConfig());
      response.setIncludeExtensionServiceWorkers(true);

      const context = createMockMcpContext();
      context.getWorkers.returns([
        createMockMcpWorker({
          id: 'sw-1',
          type: 'service_worker',
          url: 'chrome-extension://abc/sw.js',
        }),
        createMockMcpWorker({id: 'dw-2', type: 'dedicated_worker'}),
        createMockMcpWorker({id: 'shw-3', type: 'shared_worker'}),
      ]);

      const {content, structuredContent} = await response.handle(context);
      const text = getTextContent(content[0]);

      assert.ok(text.includes('## Extension Service Workers'));
      assert.ok(text.includes('sw-1: chrome-extension://abc/sw.js'));
      assert.ok(!text.includes('dw-2'));
      assert.ok(!text.includes('shw-3'));
      assert.deepEqual(
        (
          structuredContent as {
            extensionServiceWorkers?: Array<{id: string}>;
          }
        ).extensionServiceWorkers,
        [{id: 'sw-1', url: 'chrome-extension://abc/sw.js'}],
      );
    });
  });

  describe('DevTools comments snapshot regeneration note', () => {
    function createSnapshotWithNodes(
      nodes: Array<{id: string; backendNodeId?: number}>,
      verbose = false,
    ): TextSnapshot {
      const idToNode = new Map<string, TextSnapshotNode>();
      const children: TextSnapshotNode[] = [];
      for (const n of nodes) {
        const node: TextSnapshotNode = {
          id: n.id,
          role: 'generic',
          backendNodeId: n.backendNodeId,
          children: [],
          elementHandle: async () => null,
        };
        idToNode.set(n.id, node);
        children.push(node);
      }
      const rootNode: TextSnapshotNode = {
        id: '1_0',
        role: 'root',
        children,
        elementHandle: async () => null,
      };
      return new TextSnapshot({
        root: rootNode,
        idToNode,
        snapshotId: '1',
        hasSelectedElement: false,
        verbose,
      });
    }

    it('includes note when DevTools comments regenerate a standard text snapshot', async () => {
      const response = new McpResponse(createMockServerConfig());
      const page = createMockMcpPage();
      page.textSnapshot = null;
      const standardSnapshot = createSnapshotWithNodes(
        [{id: '1_1', backendNodeId: 42}],
        false,
      );
      page.resolveBackendNodeId.callsFake(async () => {
        page.textSnapshot = standardSnapshot;
        return '1_1';
      });
      response.setPage(page);
      response.setDevToolsComments([
        {
          id: 'comment-1',
          text: 'Fix the color contrast here',
          node: {backendNodeId: 42, targetId: 'target-1'},
        },
      ]);

      const context = createMockMcpContext();
      const {content, structuredContent} = await response.handle(context);
      const text = getTextContent(content[0]);

      assert.ok(
        text.includes(
          'Note: DevTools comments regenerated the standard text snapshot.',
        ),
      );
      assert.strictEqual(
        Reflect.get(structuredContent, 'commentsSnapshotRegenerated'),
        'standard',
      );
    });

    it('includes note when DevTools comments regenerate a verbose text snapshot', async () => {
      const response = new McpResponse(createMockServerConfig());
      const page = createMockMcpPage();
      page.textSnapshot = null;
      const verboseSnapshot = createSnapshotWithNodes(
        [{id: '1_1', backendNodeId: 42}],
        true,
      );
      page.resolveBackendNodeId.callsFake(async () => {
        page.textSnapshot = verboseSnapshot;
        return '1_1';
      });
      response.setPage(page);
      response.setDevToolsComments([
        {
          id: 'comment-1',
          text: 'Fix the color contrast here',
          node: {backendNodeId: 42, targetId: 'target-1'},
        },
      ]);

      const context = createMockMcpContext();
      const {content, structuredContent} = await response.handle(context);
      const text = getTextContent(content[0]);

      assert.ok(
        text.includes(
          'Note: DevTools comments regenerated the verbose text snapshot.',
        ),
      );
      assert.strictEqual(
        Reflect.get(structuredContent, 'commentsSnapshotRegenerated'),
        'verbose',
      );
    });

    it('does not include note when DevTools comments do not regenerate the snapshot', async () => {
      const response = new McpResponse(createMockServerConfig());
      const page = createMockMcpPage();
      const existingSnapshot = createSnapshotWithNodes(
        [{id: '1_1', backendNodeId: 42}],
        false,
      );
      page.textSnapshot = existingSnapshot;
      page.resolveBackendNodeId.resolves('1_1');
      response.setPage(page);
      response.setDevToolsComments([
        {
          id: 'comment-1',
          text: 'Fix the color contrast here',
          node: {backendNodeId: 42, targetId: 'target-1'},
        },
      ]);

      const context = createMockMcpContext();
      const {content, structuredContent} = await response.handle(context);
      const text = getTextContent(content[0]);

      assert.ok(!text.includes('Note: DevTools comments regenerated'));
      assert.strictEqual(
        Reflect.get(structuredContent, 'commentsSnapshotRegenerated'),
        undefined,
      );
    });

    it('does not include note when comments have no associated nodes', async () => {
      const response = new McpResponse(createMockServerConfig());
      const page = createMockMcpPage();
      page.textSnapshot = null;
      response.setPage(page);
      response.setDevToolsComments([
        {
          id: 'comment-1',
          text: 'General comment without a node',
        },
      ]);

      const context = createMockMcpContext();
      const {content, structuredContent} = await response.handle(context);
      const text = getTextContent(content[0]);

      assert.ok(!text.includes('Note: DevTools comments regenerated'));
      assert.strictEqual(
        Reflect.get(structuredContent, 'commentsSnapshotRegenerated'),
        undefined,
      );
    });
  });
});
