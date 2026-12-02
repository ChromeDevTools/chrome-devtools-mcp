/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {beforeEach, describe, it} from 'node:test';

import sinon from 'sinon';

import {
  ConsoleCollector,
  NetworkCollector,
  PageCollector,
  type ListenerMap,
} from '../../src/collectors/PageCollector.js';
import {
  DevTools,
  FrameEvent,
  type ConsoleMessage,
  type Frame,
  type HTTPRequest,
  createRemoteException,
  type Protocol,
} from '../../src/third_party/browser.js';

import {
  createMockCDPSession,
  createMockCdpJSHandle,
  createMockConsoleMessage as createMockPuppeteerConsoleMessage,
  createMockElementHandle,
  createMockHTTPRequest,
  createMockPuppeteerPage,
  type MockPuppeteerPage,
} from '../mocks.js';
import {getMockRequest, getMockBrowser} from '../utils.js';

function createMockConsoleMessage(text: string): ConsoleMessage {
  return {
    type: () => 'log',
    text: () => text,
    args: () => [],
  } as unknown as ConsoleMessage;
}

describe('PageCollector', () => {
  it('applies resource and navigation limits independently', () => {
    const pptrPage = createMockPuppeteerPage();
    const collector = new PageCollector<Error>(
      pptrPage,
      collect => ({
        pageerror: error => {
          if (error instanceof Error) {
            collect(error);
          }
        },
      }),
      {maxResourcesPerNavigation: 2, maxNavigationSaved: 4},
    );
    const errors: Error[] = [];
    for (let navigation = 0; navigation < 6; navigation++) {
      pptrPage.emit('framenavigated', pptrPage.mainFrame());
      for (let resource = 0; resource < 3; resource++) {
        const error = new Error(`${navigation}-${resource}`);
        pptrPage.emit('pageerror', error);
        if (resource > 0) {
          errors.push(error);
        }
      }
    }
    assert.deepStrictEqual(collector.getData(), errors.slice(-2));
    assert.deepStrictEqual(collector.getData(true), errors.slice(-8));
    collector.dispose();
  });

  it('works', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);

    assert.strictEqual(collector.getData()[0], request);
  });

  it('clean up after navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);

    assert.strictEqual(collector.getData()[0], request);
    page.emit('framenavigated', mainFrame);

    assert.strictEqual(collector.getData().length, 0);
  });

  it('does not clean up after same-document navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);

    assert.strictEqual(collector.getData()[0], request);

    // Simulate a same-document (SPA) navigation: Puppeteer emits
    // `FrameNavigatedWithinDocument` right before `framenavigated`.
    mainFrame.emit(FrameEvent.FrameNavigatedWithinDocument, undefined);
    page.emit('framenavigated', mainFrame);

    assert.strictEqual(collector.getData()[0], request);
  });

  it('cleans up after a cross-document navigation following a same-document one', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);

    // Same-document navigation: history is kept.
    mainFrame.emit(FrameEvent.FrameNavigatedWithinDocument, undefined);
    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData()[0], request);

    // A real cross-document navigation must still rotate the history.
    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData().length, 0);
  });

  it('does not clean up after sub frame navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);
    page.emit('framenavigated', {} as Frame);

    assert.strictEqual(collector.getData().length, 1);
  });

  it('clean up after navigation and be able to add data after', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const request = getMockRequest();
    const collector = new PageCollector(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request);

    assert.strictEqual(collector.getData()[0], request);
    page.emit('framenavigated', mainFrame);

    assert.strictEqual(collector.getData().length, 0);

    page.emit('request', request);

    assert.strictEqual(collector.getData().length, 1);
  });

  it('should assign ids to requests', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const request1 = getMockRequest();
    const request2 = getMockRequest();
    const collector = new PageCollector<HTTPRequest>(page, collect => {
      return {
        request: req => {
          collect(req);
        },
      } as ListenerMap;
    });

    page.emit('request', request1);
    page.emit('request', request2);

    assert.strictEqual(collector.getData().length, 2);

    assert.strictEqual(collector.getIdForResource(request1), 1);
    assert.strictEqual(collector.getIdForResource(request2), 2);
  });
});

describe('NetworkCollector', () => {
  it('applies both limits while retaining navigation requests', () => {
    const pptrPage = createMockPuppeteerPage();
    const collector = new NetworkCollector(pptrPage, {
      maxResourcesPerNavigation: 2,
      maxNavigationSaved: 4,
    });
    const requests: HTTPRequest[] = [];
    for (let navigation = 0; navigation < 6; navigation++) {
      const request = getMockRequest({
        navigationRequest: true,
        frame: pptrPage.mainFrame(),
      });
      pptrPage.emit('request', request);
      pptrPage.emit('framenavigated', pptrPage.mainFrame());
      for (let resource = 0; resource < 3; resource++) {
        const request = getMockRequest();
        pptrPage.emit('request', request);
        if (resource > 0) {
          requests.push(request);
        }
      }
    }
    assert.deepStrictEqual(collector.getData(), requests.slice(-2));
    // The next navigation request arrives before framenavigated, evicting
    // the oldest resource in each completed navigation.
    assert.deepStrictEqual(collector.getData(true), [
      requests[5],
      requests[7],
      requests[9],
      ...requests.slice(-2),
    ]);
    collector.dispose();
  });

  it('drops the async parents of a request initiator stack', () => {
    const pptrPage = createMockPuppeteerPage();
    const collector = new NetworkCollector(pptrPage);
    const frame: Protocol.Runtime.CallFrame = {
      functionName: 'poll',
      scriptId: '1',
      url: 'https://example.com/app.js',
      lineNumber: 0,
      columnNumber: 0,
    };
    const request = getMockRequest({
      initiator: {
        type: 'script',
        stack: {
          callFrames: [frame],
          parent: {description: 'setTimeout', callFrames: [frame]},
        },
      },
    });
    pptrPage.emit('request', request);
    assert.deepStrictEqual(request.initiator(), {
      type: 'script',
      stack: {callFrames: [frame]},
    });
    collector.dispose();
  });

  it('retains only the newest requests without navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const collector = new NetworkCollector(page);
    const requests = Array.from(
      {
        length: NetworkCollector.MAX_REQUESTS_PER_NAVIGATION + 1,
      },
      (_, index) =>
        getMockRequest({url: `http://example.com/request-${index + 1}`}),
    );

    for (const request of requests) {
      page.emit('request', request);
    }

    const retainedRequests = collector.getData();
    assert.strictEqual(
      retainedRequests.length,
      NetworkCollector.MAX_REQUESTS_PER_NAVIGATION,
    );
    assert.deepEqual(retainedRequests, requests.slice(1));
    assert.strictEqual(collector.getIdForResource(retainedRequests[0]), 2);
    assert.strictEqual(collector.getById(2), retainedRequests[0]);
    assert.throws(() => collector.getById(1), {
      message: 'Request not found for selected page',
    });
  });

  it('correctly picks up navigation requests to latest navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const request = getMockRequest();
    const navRequest = getMockRequest({
      navigationRequest: true,
      frame: page.mainFrame(),
    });
    const request2 = getMockRequest();
    const collector = new NetworkCollector(page);

    page.emit('request', request);
    page.emit('request', navRequest);

    assert.strictEqual(collector.getData()[0], request);
    assert.strictEqual(collector.getData()[1], navRequest);
    page.emit('framenavigated', mainFrame);

    assert.strictEqual(collector.getData().length, 1);
    assert.strictEqual(collector.getData()[0], navRequest);

    page.emit('request', request2);

    assert.strictEqual(collector.getData().length, 2);
    assert.strictEqual(collector.getData()[0], navRequest);
    assert.strictEqual(collector.getData()[1], request2);
  });

  it('correctly picks up after multiple back to back navigations', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const navRequest = getMockRequest({
      navigationRequest: true,
      frame: page.mainFrame(),
    });
    const navRequest2 = getMockRequest({
      navigationRequest: true,
      frame: page.mainFrame(),
    });
    const request = getMockRequest();

    const collector = new NetworkCollector(page);

    page.emit('request', navRequest);
    assert.strictEqual(collector.getData()[0], navRequest);

    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData().length, 1);
    assert.strictEqual(collector.getData()[0], navRequest);

    page.emit('request', navRequest2);
    assert.strictEqual(collector.getData().length, 2);
    assert.strictEqual(collector.getData()[0], navRequest);
    assert.strictEqual(collector.getData()[1], navRequest2);

    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData().length, 1);
    assert.strictEqual(collector.getData()[0], navRequest2);

    page.emit('request', request);
    assert.strictEqual(collector.getData().length, 2);
  });

  it('keeps redirect hops in order with only one navigation saved', () => {
    const pptrPage = createMockPuppeteerPage();
    const mainFrame = pptrPage.mainFrame();
    const collector = new NetworkCollector(pptrPage, {maxNavigationSaved: 1});
    const navigation = {
      navigationRequest: true,
      frame: pptrPage.mainFrameStub,
    };
    const previous = createMockHTTPRequest(navigation);
    const firstHop = createMockHTTPRequest(navigation);
    const secondHop = createMockHTTPRequest(navigation);
    const finalRequest = createMockHTTPRequest({
      ...navigation,
      redirectChain: [firstHop, secondHop],
    });
    firstHop.id = secondHop.id = finalRequest.id = 'document';

    pptrPage.emit('request', previous);
    pptrPage.emit('framenavigated', mainFrame);
    pptrPage.emit('request', firstHop);
    pptrPage.emit('request', secondHop);
    pptrPage.emit('request', finalRequest);
    pptrPage.emit('framenavigated', mainFrame);

    assert.deepStrictEqual(collector.getData(), [
      firstHop,
      secondHop,
      finalRequest,
    ]);
    assert.strictEqual(collector.getById(2), firstHop);
    assert.strictEqual(collector.getById(3), secondHop);
    assert.strictEqual(
      collector.find(request => 'id' in request && request.id === 'document'),
      finalRequest,
    );
    collector.dispose();
  });

  it('does not reclaim redirects on a requestless navigation', () => {
    const pptrPage = createMockPuppeteerPage();
    const mainFrame = pptrPage.mainFrame();
    const redirect = createMockHTTPRequest({
      navigationRequest: true,
      frame: pptrPage.mainFrameStub,
    });
    const navRequest = createMockHTTPRequest({
      navigationRequest: true,
      frame: pptrPage.mainFrameStub,
      redirectChain: [redirect],
    });
    const request = getMockRequest();
    const collector = new NetworkCollector(pptrPage, {maxNavigationSaved: 2});

    pptrPage.emit('request', redirect);
    pptrPage.emit('request', navRequest);
    pptrPage.emit('framenavigated', mainFrame);
    pptrPage.emit('request', request);
    // A back/forward cache restore or about:blank commits without a request.
    pptrPage.emit('framenavigated', mainFrame);

    assert.deepStrictEqual(
      {current: collector.getData(), preserved: collector.getData(true)},
      {current: [], preserved: [redirect, navRequest, request]},
    );
    collector.dispose();
  });

  it('works with previous navigations', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const navRequest = getMockRequest({
      navigationRequest: true,
      frame: page.mainFrame(),
    });
    const navRequest2 = getMockRequest({
      navigationRequest: true,
      frame: page.mainFrame(),
    });
    const request = getMockRequest();

    const collector = new NetworkCollector(page);

    page.emit('request', navRequest);
    assert.strictEqual(collector.getData(true).length, 1);

    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData(true).length, 1);

    page.emit('request', navRequest2);
    assert.strictEqual(collector.getData(true).length, 2);

    page.emit('framenavigated', mainFrame);
    assert.strictEqual(collector.getData(true).length, 2);

    page.emit('request', request);
    assert.strictEqual(collector.getData(true).length, 3);
  });

  it('should not grow beyond maxNavigationSaved', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const collector = new NetworkCollector(page);

    // Simulate 5 navigations (maxNavigationSaved is 3)
    for (let i = 0; i < 5; i++) {
      const req = getMockRequest({
        url: `http://example.com/nav${i}`,
        navigationRequest: true,
        frame: mainFrame,
      });
      page.emit('request', req);
      page.emit('framenavigated', mainFrame);
    }

    // We expect 3 arrays in navigations (current + 2 saved)
    // Each navigation has 1 request, so total should be 3
    assert.strictEqual(collector.getData(true).length, 3);
  });

  it('respects a custom maxNavigationSaved', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const collector = new NetworkCollector(page, {maxNavigationSaved: 5});

    for (let i = 0; i < 7; i++) {
      const req = getMockRequest({
        url: `http://example.com/nav${i}`,
        navigationRequest: true,
        frame: mainFrame,
      });
      page.emit('request', req);
      page.emit('framenavigated', mainFrame);
    }

    assert.strictEqual(collector.getData(true).length, 5);
  });

  it('bounds retained navigation buckets with redirects and subframes', async () => {
    class TestNetworkCollector extends NetworkCollector {
      get navigationSizes(): number[] {
        return this.storage.map(requests => requests.length);
      }
    }

    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const mainFrame = page.mainFrame();
    const collector = new TestNetworkCollector(page, {
      maxResourcesPerNavigation: 3,
    });

    const firstNavigation = getMockRequest({
      url: 'http://example.com/first',
      navigationRequest: true,
      frame: mainFrame,
    });
    const firstResource = getMockRequest({
      url: 'http://example.com/first-resource',
    });
    const subframeResource = getMockRequest({
      url: 'http://example.com/subframe-resource',
    });
    page.emit('request', firstNavigation);
    page.emit('framenavigated', mainFrame);
    page.emit('request', firstResource);
    page.emit('framenavigated', {} as Frame);
    page.emit('request', subframeResource);

    const redirectNavigation = getMockRequest({
      url: 'http://example.com/redirect',
      navigationRequest: true,
      frame: mainFrame,
    });
    const redirectedNavigation = getMockRequest({
      url: 'http://example.com/redirected',
      navigationRequest: true,
      frame: mainFrame,
      redirectChain: [redirectNavigation],
    });
    const redirectedResource = getMockRequest({
      url: 'http://example.com/redirected-resource',
    });
    page.emit('request', redirectNavigation);
    page.emit('request', redirectedNavigation);
    page.emit('framenavigated', mainFrame);
    page.emit('request', redirectedResource);

    const finalNavigation = getMockRequest({
      url: 'http://example.com/final',
      navigationRequest: true,
      frame: mainFrame,
    });
    const finalResource1 = getMockRequest({
      url: 'http://example.com/final-resource-1',
    });
    const finalResource2 = getMockRequest({
      url: 'http://example.com/final-resource-2',
    });
    page.emit('request', finalNavigation);
    page.emit('framenavigated', mainFrame);
    page.emit('request', finalResource1);
    page.emit('request', finalResource2);

    assert.deepEqual(collector.getData(true), [
      subframeResource,
      redirectedNavigation,
      redirectedResource,
      finalNavigation,
      finalResource1,
      finalResource2,
    ]);
    assert.strictEqual(collector.getData().length, 3);
    assert.strictEqual(collector.getData()[0], finalNavigation);
    assert.deepEqual(collector.navigationSizes, [3, 2, 1]);
  });
});

describe('ConsoleCollector', () => {
  let issue: Protocol.Audits.InspectorIssue;

  beforeEach(() => {
    issue = {
      code: 'MixedContentIssue',
      details: {
        mixedContentIssueDetails: {
          insecureURL: 'test.url',
          resolutionStatus: 'MixedContentBlocked',
          mainResourceURL: '',
        },
      },
    };
  });

  for (const maxResourcesPerNavigation of [undefined, 2]) {
    it(`retains a custom navigation history with resource limit ${maxResourcesPerNavigation}`, () => {
      const pptrPage = createMockPuppeteerPage();
      const collector = new ConsoleCollector(
        pptrPage,
        collect => ({
          pageerror: error => {
            if (error instanceof Error) {
              collect(error);
            }
          },
        }),
        {maxResourcesPerNavigation, maxNavigationSaved: 4},
      );
      const errors: Error[] = [];
      for (let navigation = 0; navigation < 6; navigation++) {
        pptrPage.emit('framenavigated', pptrPage.mainFrame());
        for (let resource = 0; resource < 3; resource++) {
          const error = new Error(`${navigation}-${resource}`);
          pptrPage.emit('pageerror', error);
          if (maxResourcesPerNavigation === undefined || resource > 0) {
            errors.push(error);
          }
        }
      }
      const retainedPerNavigation = maxResourcesPerNavigation ?? 3;
      assert.deepStrictEqual(
        collector.getData(),
        errors.slice(-retainedPerNavigation),
      );
      assert.deepStrictEqual(
        collector.getData(true),
        errors.slice(-4 * retainedPerNavigation),
      );
      collector.dispose();
    });
  }

  it('collects issues', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const collector = new ConsoleCollector(page, collect => {
      return {
        devtoolsAggregatedIssue: issue => {
          collect(issue);
        },
      } as ListenerMap;
    });

    const issue2 = {
      code: 'ElementAccessibilityIssue' as const,
      details: {
        elementAccessibilityIssueDetails: {
          nodeId: 1,
          elementAccessibilityIssueReason: 'DisallowedSelectChild',
          hasDisallowedAttributes: true,
        },
      },
    } satisfies Protocol.Audits.InspectorIssue;

    page.emit('issue', issue);
    page.emit('issue', issue2);
    const data = collector.getData();
    assert.strictEqual(data.length, 2);
  });

  it('silently ignores unmapped PerformanceIssue events', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const warnStub = sinon.stub(console, 'warn');

    const collector = new ConsoleCollector(page, collect => {
      return {
        devtoolsAggregatedIssue: issue => {
          collect(issue);
        },
      } as ListenerMap;
    });

    const performanceIssue = {
      code: 'PerformanceIssue',
      details: {
        performanceIssueDetails: {
          performanceIssueType: 'DocumentCookie',
        },
      },
    } as unknown as Protocol.Audits.InspectorIssue;

    page.emit('issue', performanceIssue);

    assert.strictEqual(collector.getData().length, 0);
    sinon.assert.notCalled(warnStub);
  });

  it('filters duplicated issues', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];

    const collector = new ConsoleCollector(page, collect => {
      return {
        devtoolsAggregatedIssue: issue => {
          collect(issue);
        },
      } as ListenerMap;
    });

    page.emit('issue', issue);
    page.emit('issue', issue);
    const data = collector.getData();
    assert.strictEqual(data.length, 1);
    const collectedIssue = data[0];
    assert(collectedIssue instanceof DevTools.AggregatedIssue);
    assert.strictEqual(collectedIssue.code(), 'MixedContentIssue');
    assert.strictEqual(collectedIssue.getAggregatedIssuesCount(), 1);
  });

  it('emits UncaughtErrors for page exception events', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const onUncaughtErrorListener = sinon.spy();
    new ConsoleCollector(page, () => {
      return {
        uncaughtError: onUncaughtErrorListener,
      } as ListenerMap;
    });

    page.emit(
      'exception',
      // @ts-expect-error the internal RemoteException type differs from the public one.
      createRemoteException({
        exceptionId: 1,
        exception: {type: 'object', description: 'SyntaxError: Expected {'},
        text: 'Uncaught',
        lineNumber: 0,
        columnNumber: 0,
        stackTrace: {callFrames: []},
      }),
    );

    sinon.assert.calledOnceWithMatch(
      onUncaughtErrorListener,
      sinon.match(e => {
        return (
          e.details.exception.description === 'SyntaxError: Expected {',
          e.details.text === 'Uncaught',
          e.details.stackTrace.callFrames.length === 0
        );
      }),
    );
  });

  describe('exception routing', () => {
    function emitException(
      pptrPage: MockPuppeteerPage,
      handle?: ReturnType<typeof createMockCdpJSHandle>,
    ): void {
      pptrPage.emit(
        'exception',
        createRemoteException(
          {
            exceptionId: 1,
            exception: {type: 'object', subtype: 'error', objectId: '1'},
            text: 'Uncaught',
            lineNumber: 0,
            columnNumber: 0,
          },
          handle,
        ),
      );
    }

    function collectUncaughtErrors(
      pptrPage: MockPuppeteerPage,
    ): sinon.SinonSpy {
      const onUncaughtError = sinon.spy();
      new ConsoleCollector(pptrPage, () => {
        return {uncaughtError: onUncaughtError} as ListenerMap;
      });
      return onUncaughtError;
    }

    it('uses the worker session and target for an exception from a worker', () => {
      const pptrPage = createMockPuppeteerPage();
      const onUncaughtError = collectUncaughtErrors(pptrPage);
      const workerSession = createMockCDPSession({targetId: 'worker-1'});

      emitException(
        pptrPage,
        createMockCdpJSHandle({type: 'object'}, workerSession),
      );

      sinon.assert.calledOnceWithMatch(
        onUncaughtError,
        sinon.match({
          targetId: 'worker-1',
          session: sinon.match.same(workerSession),
          fromOtherTarget: true,
        }),
      );
    });

    it('uses the page session and target for an exception from the page', () => {
      const pptrPage = createMockPuppeteerPage();
      const onUncaughtError = collectUncaughtErrors(pptrPage);
      // @ts-expect-error internal API
      const pageSession = pptrPage._client();

      emitException(
        pptrPage,
        createMockCdpJSHandle({type: 'object'}, pageSession),
      );

      sinon.assert.calledOnceWithMatch(
        onUncaughtError,
        sinon.match({
          targetId: '<mock>',
          session: sinon.match.same(pageSession),
          fromOtherTarget: false,
        }),
      );
    });

    it('uses the page session for an exception without a handle', () => {
      const pptrPage = createMockPuppeteerPage();
      const onUncaughtError = collectUncaughtErrors(pptrPage);
      // @ts-expect-error internal API
      const pageSession = pptrPage._client();

      emitException(pptrPage);

      sinon.assert.calledOnceWithMatch(
        onUncaughtError,
        sinon.match({
          targetId: '<mock>',
          session: sinon.match.same(pageSession),
          fromOtherTarget: false,
        }),
      );
    });

    it('falls back to the page target when the session has no target', () => {
      const pptrPage = createMockPuppeteerPage();
      const onUncaughtError = collectUncaughtErrors(pptrPage);
      const workerSession = createMockCDPSession();
      workerSession.target.throws(new Error('Target must exist'));

      emitException(
        pptrPage,
        createMockCdpJSHandle({type: 'object'}, workerSession),
      );

      sinon.assert.calledOnceWithMatch(
        onUncaughtError,
        sinon.match({
          targetId: '<mock>',
          session: sinon.match.same(workerSession),
          fromOtherTarget: true,
        }),
      );
    });

    it('compares with the current page session after the session changes', () => {
      const pptrPage = createMockPuppeteerPage();
      const onUncaughtError = collectUncaughtErrors(pptrPage);
      const activatedSession = createMockCDPSession({targetId: 'activated'});
      // @ts-expect-error internal API
      pptrPage._client.returns(activatedSession);

      emitException(
        pptrPage,
        createMockCdpJSHandle({type: 'object'}, activatedSession),
      );

      sinon.assert.calledOnceWithMatch(
        onUncaughtError,
        sinon.match({
          targetId: 'activated',
          session: sinon.match.same(activatedSession),
          fromOtherTarget: false,
        }),
      );
    });
  });

  it('retains only the newest messages per navigation', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const cap = 5;
    const collector = new ConsoleCollector(
      page,
      collect => {
        return {
          console: (msg: ConsoleMessage) => {
            collect(msg);
          },
        } as ListenerMap;
      },
      {maxResourcesPerNavigation: cap},
    );

    const messages = Array.from({length: cap + 3}, (_, i) =>
      createMockConsoleMessage(`msg-${i}`),
    );

    for (const msg of messages) {
      page.emit('console', msg);
    }

    const retained = collector.getData();
    assert.strictEqual(retained.length, cap);
    assert.deepEqual(retained, messages.slice(messages.length - cap));
  });

  it('disposes the arguments of the messages it drops', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const collector = new ConsoleCollector(
      page,
      collect => ({
        console: (msg: ConsoleMessage) => {
          collect(msg);
        },
      }),
      {maxResourcesPerNavigation: 1},
    );
    const dropped = createMockElementHandle().handle;
    const kept = createMockElementHandle().handle;

    page.emit('console', createMockPuppeteerConsoleMessage({args: [dropped]}));
    page.emit('console', createMockPuppeteerConsoleMessage({args: [kept]}));

    sinon.assert.calledOnceWithExactly(dropped.dispose);
    sinon.assert.notCalled(kept.dispose);
    collector.dispose();
  });

  it('uses MAX_MESSAGES_PER_NAVIGATION as the default cap', async () => {
    const browser = getMockBrowser();
    const page = (await browser.pages())[0];
    const collector = new ConsoleCollector(page, collect => {
      return {
        console: (msg: ConsoleMessage) => {
          collect(msg);
        },
      } as ListenerMap;
    });

    const messages = Array.from(
      {length: ConsoleCollector.MAX_MESSAGES_PER_NAVIGATION + 1},
      (_, i) => createMockConsoleMessage(`msg-${i}`),
    );

    for (const msg of messages) {
      page.emit('console', msg);
    }

    assert.strictEqual(
      collector.getData().length,
      ConsoleCollector.MAX_MESSAGES_PER_NAVIGATION,
    );
  });
});
