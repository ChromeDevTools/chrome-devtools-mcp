/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {FakeIssuesManager} from '../devtools/DevtoolsUtils.js';
import {
  DevTools,
  FrameEvent,
  type CDPSession,
  type ConsoleMessage,
  type Protocol,
  type Issue,
  type Frame,
  type Handler,
  type HTTPRequest,
  type Page,
  type PageEvents as PuppeteerPageEvents,
  type RemoteException,
} from '../third_party/browser.js';
import {
  createIdGenerator,
  stableIdSymbol,
  type WithSymbolId,
} from '../utils/id.js';
import {logger} from '../utils/logger.js';

import {DEFAULT_MAX_NAVIGATION_SAVED} from './constants.js';

export class UncaughtError {
  readonly details: Protocol.Runtime.ExceptionDetails;
  readonly targetId: string;
  readonly session?: CDPSession;
  /**
   * True when the exception was thrown by another target than the page that
   * reported it, such as a dedicated worker. The page's DevTools universe
   * cannot resolve the scripts of that target.
   */
  readonly fromOtherTarget: boolean;

  constructor(
    details: Protocol.Runtime.ExceptionDetails,
    targetId: string,
    session?: CDPSession,
    fromOtherTarget = false,
  ) {
    this.details = details;
    this.targetId = targetId;
    this.session = session;
    this.fromOtherTarget = fromOtherTarget;
  }

  /**
   * Builds an `UncaughtError` from a Puppeteer `exception` event, or returns
   * `undefined` when the raw exception details are not available.
   */
  static fromException(
    exception: RemoteException,
    targetId: string,
    session: CDPSession,
  ): UncaughtError | undefined {
    const details: Protocol.Runtime.ExceptionDetails | undefined =
      // @ts-expect-error use internal Puppeteer API to get raw exception details.
      exception._rawExceptionDetails();
    if (!details) {
      return undefined;
    }
    const handle = exception.handle();
    // Keep the exception object alive so its stack and cause resolve later.
    handle?.move();
    // Exceptions of dedicated workers are forwarded to the page. Their objects
    // and scripts belong to the worker session and target, not the page.
    const handleSession: CDPSession =
      // @ts-expect-error use internal Puppeteer API to get the handle session.
      handle?.client ?? session;
    if (handleSession === session) {
      return new UncaughtError(details, targetId, session);
    }
    let handleTargetId = targetId;
    try {
      // @ts-expect-error use internal Puppeteer API to get target ID
      handleTargetId = handleSession.target()._targetId;
    } catch {
      // `target()` throws for a session without a target; keep the given target.
    }
    return new UncaughtError(details, handleTargetId, handleSession, true);
  }
}

interface PageEvents extends PuppeteerPageEvents {
  devtoolsAggregatedIssue: DevTools.AggregatedIssue;
  uncaughtError: UncaughtError;
}

export type ListenerMap<EventMap extends PageEvents = PageEvents> = {
  [
    K in keyof EventMap as string extends K
      ? never
      : number extends K
        ? never
        : symbol extends K
          ? never
          : K
  ]?: (event: EventMap[K]) => void;
};

export interface PageCollectorOptions {
  maxResourcesPerNavigation?: number;
  maxNavigationSaved?: number;
}

export class PageCollector<T> {
  protected pptrPage: Page;
  #listeners?: ListenerMap<PageEvents>;
  #pendingSameDocumentNavigation = false;
  #frameNavigatedWithinDocumentTarget?: Frame;
  protected readonly maxNavigationSaved: number;

  /**
   * This maps a Page to a list of navigations with a sub-list
   * of all collected resources.
   * The newer navigations come first.
   */
  protected storage: Array<Array<WithSymbolId<T>>> = [[]];

  /** Receives the items that `maxResourcesPerNavigation` removes. */
  protected onEvicted(_items: Array<WithSymbolId<T>>): void {}

  constructor(
    page: Page,
    listeners: (collector: (item: T) => void) => ListenerMap<PageEvents>,
    {
      maxResourcesPerNavigation,
      maxNavigationSaved = DEFAULT_MAX_NAVIGATION_SAVED,
    }: PageCollectorOptions = {},
  ) {
    this.pptrPage = page;
    this.maxNavigationSaved = maxNavigationSaved;
    this.#attachFrameNavigatedWithinDocumentListener();

    const idGenerator = createIdGenerator();

    const listenerMap = listeners(value => {
      const withId = value as WithSymbolId<T>;
      withId[stableIdSymbol] = idGenerator();
      this.storage[0].push(withId);
      if (
        maxResourcesPerNavigation !== undefined &&
        this.storage[0].length > maxResourcesPerNavigation
      ) {
        const evicted = this.storage[0].splice(
          0,
          this.storage[0].length - maxResourcesPerNavigation,
        );
        this.onEvicted(evicted);
      }
    });

    listenerMap['framenavigated'] = (frame: Frame) => {
      // Only split the storage on main frame navigation
      if (frame !== this.pptrPage.mainFrame()) {
        return;
      }
      // Re-attach the listener to the current main frame: a cross-document
      // navigation may have replaced the frame object, so the reference
      // captured at construction time would be stale.
      this.#attachFrameNavigatedWithinDocumentListener();
      // Same-document (SPA) navigations also emit `framenavigated`, but they
      // must not rotate the retained history. Puppeteer emits
      // `FrameNavigatedWithinDocument` right before `FrameNavigated` for such
      // navigations, so consume the flag here to skip the split.
      if (this.#pendingSameDocumentNavigation) {
        this.#pendingSameDocumentNavigation = false;
        return;
      }
      this.splitAfterNavigation();
    };

    for (const [name, listener] of Object.entries(listenerMap)) {
      this.pptrPage.on(name, listener as Handler<unknown>);
    }

    this.#listeners = listenerMap;
  }

  dispose(): void {
    this.#detachFrameNavigatedWithinDocumentListener();
    if (this.#listeners) {
      for (const [name, listener] of Object.entries(this.#listeners)) {
        this.pptrPage.off(name, listener as Handler<unknown>);
      }
    }
  }

  // Puppeteer emits this right before the page-level navigation event for
  // same-document (SPA) navigations, which lets `framenavigated` skip the
  // history rotation for those navigations.
  #onFrameNavigatedWithinDocument = (): void => {
    this.#pendingSameDocumentNavigation = true;
  };

  #attachFrameNavigatedWithinDocumentListener(): void {
    this.#detachFrameNavigatedWithinDocumentListener();
    this.#frameNavigatedWithinDocumentTarget = this.pptrPage.mainFrame();
    this.#frameNavigatedWithinDocumentTarget.on(
      FrameEvent.FrameNavigatedWithinDocument,
      this.#onFrameNavigatedWithinDocument,
    );
  }

  #detachFrameNavigatedWithinDocumentListener(): void {
    if (this.#frameNavigatedWithinDocumentTarget) {
      this.#frameNavigatedWithinDocumentTarget.off(
        FrameEvent.FrameNavigatedWithinDocument,
        this.#onFrameNavigatedWithinDocument,
      );
      this.#frameNavigatedWithinDocumentTarget = undefined;
    }
  }

  protected splitAfterNavigation(): void {
    // Add the latest navigation first
    this.storage.unshift([]);
    this.storage.splice(this.maxNavigationSaved);
  }

  getData(includePreservedData?: boolean): T[] {
    if (!includePreservedData) {
      return this.storage[0];
    }

    const data: T[] = [];
    for (let index = this.maxNavigationSaved; index >= 0; index--) {
      if (this.storage[index]) {
        data.push(...this.storage[index]);
      }
    }
    return data;
  }

  getIdForResource(resource: WithSymbolId<T>): number {
    return resource[stableIdSymbol] ?? -1;
  }

  getById(stableId: number): T {
    const item = this.find(item => item[stableIdSymbol] === stableId);

    if (!item) {
      throw new Error('Request not found for selected page');
    }

    return item;
  }

  find(
    filter: (item: WithSymbolId<T>) => boolean,
  ): WithSymbolId<T> | undefined {
    for (const navigation of this.storage) {
      const item = navigation.findLast(filter);
      if (item) {
        return item;
      }
    }
    return;
  }
}

export class ConsoleCollector extends PageCollector<
  ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError
> {
  static readonly MAX_MESSAGES_PER_NAVIGATION = 10_000;

  #subscriber?: PageEventSubscriber;

  constructor(
    page: Page,
    listeners: (
      collector: (
        item: ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError,
      ) => void,
    ) => ListenerMap<PageEvents>,
    {
      maxResourcesPerNavigation = ConsoleCollector.MAX_MESSAGES_PER_NAVIGATION,
      maxNavigationSaved,
    }: PageCollectorOptions = {},
  ) {
    super(page, listeners, {maxResourcesPerNavigation, maxNavigationSaved});
    this.#subscriber = new PageEventSubscriber(this.pptrPage);
    this.#subscriber.subscribe();
  }

  override dispose(): void {
    super.dispose();
    this.#subscriber?.unsubscribe();
  }

  protected override onEvicted(
    items: Array<
      WithSymbolId<
        ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError
      >
    >,
  ): void {
    for (const item of items) {
      if (!('args' in item)) {
        continue;
      }
      for (const arg of item.args()) {
        void arg.dispose().catch(error => {
          logger?.('Failed to dispose a console message argument', error);
        });
      }
    }
  }
}

class PageEventSubscriber {
  #issueManager = new FakeIssuesManager();
  #issueAggregator = new DevTools.IssueAggregator(this.#issueManager);
  #seenKeys = new Set<string>();
  #seenIssues = new Set<DevTools.AggregatedIssue>();
  #page: Page;
  #pendingSameDocumentNavigation = false;
  #frameNavigatedWithinDocumentTarget?: Frame;

  constructor(page: Page) {
    this.#page = page;
  }

  #resetIssueAggregator(): void {
    this.#issueManager = new FakeIssuesManager();
    if (this.#issueAggregator) {
      this.#issueAggregator.removeEventListener(
        DevTools.IssueAggregatorEvents.AGGREGATED_ISSUE_UPDATED,
        this.#onAggregatedIssue,
      );
    }
    this.#issueAggregator = new DevTools.IssueAggregator(this.#issueManager);
    this.#issueAggregator.addEventListener(
      DevTools.IssueAggregatorEvents.AGGREGATED_ISSUE_UPDATED,
      this.#onAggregatedIssue,
    );
  }

  subscribe(): void {
    this.#resetIssueAggregator();
    this.#page.on('framenavigated', this.#onFrameNavigated);
    this.#page.on('issue', this.#onIssueAdded);
    this.#page.on('exception', this.#onException);
    this.#attachFrameNavigatedWithinDocumentListener();
  }

  unsubscribe(): void {
    this.#seenKeys.clear();
    this.#seenIssues.clear();
    this.#detachFrameNavigatedWithinDocumentListener();
    this.#page.off('framenavigated', this.#onFrameNavigated);
    this.#page.off('issue', this.#onIssueAdded);
    this.#page.off('exception', this.#onException);
    if (this.#issueAggregator) {
      this.#issueAggregator.removeEventListener(
        DevTools.IssueAggregatorEvents.AGGREGATED_ISSUE_UPDATED,
        this.#onAggregatedIssue,
      );
    }
  }

  #onAggregatedIssue = (
    event: DevTools.Common.EventTarget.EventTargetEvent<DevTools.AggregatedIssue>,
  ): void => {
    if (this.#seenIssues.has(event.data)) {
      return;
    }
    this.#seenIssues.add(event.data);
    this.#page.emit('devtoolsAggregatedIssue', event.data);
  };

  #onException = (exception: RemoteException): void => {
    // Read at event time: prerender activation swaps the page session.
    // @ts-expect-error use existing CDP client (internal Puppeteer API).
    const pageSession: CDPSession = this.#page._client();
    const error = UncaughtError.fromException(
      exception,
      // @ts-expect-error use internal Puppeteer API to get target ID
      pageSession.target()._targetId,
      pageSession,
    );
    if (error) {
      this.#page.emit('uncaughtError', error);
    }
  };

  // On navigation, we reset issue aggregation.
  #onFrameNavigated = (frame: Frame): void => {
    // Only split the storage on main frame navigation
    if (frame !== frame.page().mainFrame()) {
      return;
    }
    // Re-attach the listener to the current main frame: a cross-document
    // navigation may have replaced the frame object, so the reference
    // captured at construction time would be stale.
    this.#attachFrameNavigatedWithinDocumentListener();
    if (this.#pendingSameDocumentNavigation) {
      this.#pendingSameDocumentNavigation = false;
      return;
    }
    this.#seenKeys.clear();
    this.#seenIssues.clear();
    this.#resetIssueAggregator();
  };

  // Puppeteer emits this right before the page-level navigation event for
  // same-document (SPA) navigations, which lets `framenavigated` skip the
  // issue aggregation reset for those navigations.
  #onFrameNavigatedWithinDocument = (): void => {
    this.#pendingSameDocumentNavigation = true;
  };

  #attachFrameNavigatedWithinDocumentListener(): void {
    this.#detachFrameNavigatedWithinDocumentListener();
    this.#frameNavigatedWithinDocumentTarget = this.#page.mainFrame();
    this.#frameNavigatedWithinDocumentTarget.on(
      FrameEvent.FrameNavigatedWithinDocument,
      this.#onFrameNavigatedWithinDocument,
    );
  }

  #detachFrameNavigatedWithinDocumentListener(): void {
    if (this.#frameNavigatedWithinDocumentTarget) {
      this.#frameNavigatedWithinDocumentTarget.off(
        FrameEvent.FrameNavigatedWithinDocument,
        this.#onFrameNavigatedWithinDocument,
      );
      this.#frameNavigatedWithinDocumentTarget = undefined;
    }
  }

  #onIssueAdded = (inspectorIssue: Issue): void => {
    try {
      // @ts-expect-error The types are mismatched but they
      // are coming from CDP
      if (!DevTools.isIssueCodeSupported(inspectorIssue.code)) {
        return;
      }
      const issue = DevTools.createIssuesFromProtocolIssue(
        null,
        // @ts-expect-error Protocol types diverge.
        inspectorIssue,
      )[0];
      if (!issue) {
        logger?.('No issue mapping for the issue: ', inspectorIssue.code);
        return;
      }

      const primaryKey = issue.primaryKey();
      if (this.#seenKeys.has(primaryKey)) {
        return;
      }
      this.#seenKeys.add(primaryKey);
      this.#issueManager.dispatchEventToListeners(
        DevTools.IssuesManagerEvents.ISSUE_ADDED,
        {
          issue,
          // @ts-expect-error We don't care that issues model is null
          issuesModel: null,
        },
      );
    } catch (error) {
      logger?.('Error creating a new issue', error);
    }
  };
}

export class NetworkCollector extends PageCollector<HTTPRequest> {
  static readonly MAX_REQUESTS_PER_NAVIGATION = 1_000;

  /** The final request of the latest navigation, if any. */
  #navigationRequest?: HTTPRequest;

  constructor(
    page: Page,
    {
      maxResourcesPerNavigation = NetworkCollector.MAX_REQUESTS_PER_NAVIGATION,
      maxNavigationSaved,
    }: PageCollectorOptions = {},
    listeners: (
      collector: (item: HTTPRequest) => void,
    ) => ListenerMap<PageEvents> = collect => {
      return {
        request: req => {
          // With the debugger `createTargetUniverse()` starts, initiator stacks
          // carry up to 32 async parents, which no tool reads.
          const stack = req.initiator()?.stack;
          if (stack) {
            delete stack.parent;
          }
          collect(req);
        },
      } as ListenerMap;
    },
  ) {
    super(page, listeners, {maxResourcesPerNavigation, maxNavigationSaved});
  }
  override splitAfterNavigation(): void {
    const requests = this.storage[0];

    // A requestless navigation must not reclaim the previous navigation's
    // final request or any of its earlier redirect hops.
    const previousRequestIdx = this.#navigationRequest
      ? requests.indexOf(this.#navigationRequest)
      : -1;
    const lastRequestIdx = requests.findLastIndex((request, index) => {
      return (
        index > previousRequestIdx &&
        request.frame() === this.pptrPage.mainFrame() &&
        request.isNavigationRequest()
      );
    });

    if (lastRequestIdx !== -1) {
      this.#navigationRequest = requests[lastRequestIdx];
      const redirectChain = this.#navigationRequest.redirectChain();
      const firstRedirectIdx = redirectChain.length
        ? requests.findIndex(request => redirectChain.includes(request))
        : -1;
      const fromCurrentNavigation = requests.splice(
        firstRedirectIdx === -1 ? lastRequestIdx : firstRedirectIdx,
      );
      this.storage.unshift(fromCurrentNavigation);
    } else {
      this.#navigationRequest = undefined;
      this.storage.unshift([]);
    }
    this.storage.splice(this.maxNavigationSaved);
  }
}
