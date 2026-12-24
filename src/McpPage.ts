// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {
  ConsoleCollector,
  NetworkCollector,
  type ListenerMap,
  type UncaughtError,
} from './collectors/PageCollector.js';
import type {ReadonlyServerConfig} from './config/ServerConfig.js';
import {DevToolsCommentBridge} from './devtools/DevToolsCommentBridge.js';
import {
  createTargetUniverse,
  type TargetUniverse,
} from './devtools/DevtoolsUtils.js';
import type {ElementCssStyles} from './formatters/CssFormatter.js';
import {LogpointManager} from './LogpointManager.js';
import {
  NetworkOverrideManager,
  type NetworkOverride,
  type NetworkMockFilter,
  type NetworkMockInput,
} from './NetworkOverrideManager.js';
import {TextSnapshot} from './TextSnapshot.js';
import {
  type Locator,
  type Dialog,
  type ElementHandle,
  type Frame,
  type Viewport,
  type WebMCPTool,
  type Protocol,
  type Page,
  type Target,
  type ConsoleMessage,
  type HTTPRequest,
  DevTools,
  TimeoutError,
} from './third_party/browser.js';
import {
  type Flags,
  type JSONSchema7Definition,
  lighthouseNavigation,
  lighthouseSnapshot,
  PredefinedNetworkConditions,
  type RunnerResult,
} from './third_party/index.js';
import type {ToolGroups} from './tools/thirdPartyDeveloper.js';
import type {
  ContextPage,
  DevToolsData,
  MemoryMetrics,
  Response,
  RunningPerformanceTrace,
  ScreenRecorderData,
  StoppedScreencast,
  WebAuthnAuthenticatorConfig,
  WebAuthnAuthenticatorState,
} from './tools/ToolDefinition.js';
import type {
  EmulationSettings,
  ForcedColors,
  GeolocationOptions,
  PrefersContrast,
  PrefersReducedMotion,
  TextSnapshotNode,
} from './types.js';
import {getErrorMessage} from './utils/errorHandling.js';
import {logger} from './utils/logger.js';
import type {Logpoint, LogpointOptions} from './utils/logpoint.js';
import {withTimeout} from './utils/timeout.js';
import {
  getNetworkMultiplierFromString,
  WaitForHelper,
  type WaitForEventsResult,
  type WaitForHelperOptions,
} from './utils/WaitForHelper.js';

const WEBAUTHN_PROTOCOLS = {
  ctap2: DevTools.Protocol.WebAuthn.AuthenticatorProtocol.Ctap2,
  u2f: DevTools.Protocol.WebAuthn.AuthenticatorProtocol.U2f,
};

const WEBAUTHN_TRANSPORTS = {
  internal: DevTools.Protocol.WebAuthn.AuthenticatorTransport.Internal,
  usb: DevTools.Protocol.WebAuthn.AuthenticatorTransport.Usb,
  nfc: DevTools.Protocol.WebAuthn.AuthenticatorTransport.Nfc,
  ble: DevTools.Protocol.WebAuthn.AuthenticatorTransport.Ble,
  hybrid: DevTools.Protocol.WebAuthn.AuthenticatorTransport.Hybrid,
};

interface WebAuthnAuthenticator {
  id: DevTools.Protocol.WebAuthn.AuthenticatorId;
  options: Omit<WebAuthnAuthenticatorState, 'credentials'>;
}

interface PageSession {
  pptrPage: Page;
  networkCollector: NetworkCollector;
  consoleCollector: ConsoleCollector;
  networkOverrideManager: NetworkOverrideManager;
  focusEmulationRequested: boolean;
  devtoolsUniverse?: TargetUniverse;
  dialog?: Dialog;
  logpointManager?: LogpointManager;
  commentBridge?: DevToolsCommentBridge;
  screenRecorder: ScreenRecorderData | null;
  webAuthnEnabled: boolean;
  webAuthnAuthenticator?: WebAuthnAuthenticator;
  runningPerformanceTrace: RunningPerformanceTrace | null;
}

const WEBAUTHN_CREATION_OPTIONS = [
  'protocol',
  'transport',
  'hasResidentKey',
  'hasUserVerification',
] as const;

export function replaceHtmlElementsWithUids(
  schema: JSONSchema7Definition,
): void {
  if (typeof schema === 'boolean') {
    return;
  }

  let isHtmlElement = false;
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'x-mcp-type' && value === 'HTMLElement') {
      isHtmlElement = true;
      break;
    }
  }

  if (isHtmlElement) {
    schema.properties = {uid: {type: 'string'}};
    schema.required = ['uid'];
  }

  if (schema.properties) {
    for (const key of Object.keys(schema.properties)) {
      replaceHtmlElementsWithUids(schema.properties[key]);
    }
  }

  if (schema.items) {
    if (Array.isArray(schema.items)) {
      for (const item of schema.items) {
        replaceHtmlElementsWithUids(item);
      }
    } else {
      replaceHtmlElementsWithUids(schema.items);
    }
  }

  if (schema.anyOf) {
    for (const s of schema.anyOf) {
      replaceHtmlElementsWithUids(s);
    }
  }
  if (schema.allOf) {
    for (const s of schema.allOf) {
      replaceHtmlElementsWithUids(s);
    }
  }
  if (schema.oneOf) {
    for (const s of schema.oneOf) {
      replaceHtmlElementsWithUids(s);
    }
  }
}

function isDebuggingWebMcpTool(tool: WebMCPTool): boolean {
  return Boolean(
    tool.annotations &&
    'debugging' in tool.annotations &&
    tool.annotations.debugging === true,
  );
}

const DEFAULT_TIMEOUT = 5_000;
const NAVIGATION_TIMEOUT = 10_000;
const DEVTOOLS_UNIVERSE_TIMEOUT_MS = 5_000;

/**
 * Chrome reports a URL-derived placeholder as the target title until the
 * document provides one. The placeholder omits the `http://` / `https://`
 * scheme and the trailing slash of a bare hostname.
 */
function isPlaceholderTitle(title: string, url: string): boolean {
  if (title === url) {
    return true;
  }
  const withoutScheme = url.replace(/^https?:\/\//, '');
  return title === withoutScheme || title === withoutScheme.replace(/\/$/, '');
}

function isBackendNodeId(
  id: unknown,
): id is DevTools.Protocol.DOM.BackendNodeId {
  return typeof id === 'number';
}

function normalizedTextSelector(value: string): string | undefined {
  // Puppeteer's selector parser drops U+2028/U+2029 to an empty string,
  // which would match any element on the page.
  if (/[\u2028\u2029]/.test(value)) {
    return undefined;
  }
  // Replace raw line breaks with spaces because Puppeteer's selector parser
  // breaks on \r/\n, and Puppeteer collapses ASCII spaces on its own.
  const singleLine = value.replace(/[\r\n]/g, ' ');
  // Escape only \ and " instead of using JSON.stringify, because Puppeteer
  // strips backslashes literally and does not decode JSON escapes like \b.
  const escaped = singleLine.replace(/[\\"]/g, '\\$&');
  return `::-p-text-normalized("${escaped}")`;
}

function textSelectors(text: string[]): string[] {
  return text.flatMap(value => {
    const selectors = [`aria/${value}`, `text/${value}`];
    const normalizedSelector = normalizedTextSelector(value);
    if (normalizedSelector) {
      selectors.push(normalizedSelector);
    }
    return selectors;
  });
}

/**
 * Per-page state wrapper. Consolidates dialog, snapshot, emulation,
 * and metadata that were previously scattered across Maps in McpContext.
 *
 * Internal class consumed only by McpContext. Fields are public for direct
 * read/write access. The dialog field is private because it requires an
 * event listener lifecycle managed by the init/dispose pair.
 */
export class McpPage implements ContextPage {
  readonly target: Target;
  readonly id: number;

  #session?: PageSession;
  #initPromise?: Promise<void>;
  #disposed = false;
  #closed = false;
  #pageClosed = false;

  // Snapshot
  textSnapshot: TextSnapshot | null = null;
  uniqueBackendNodeIdToMcpId: Map<string, string> = new Map<string, string>();
  extraHandles: ElementHandle[] = [];

  // Emulation
  emulationSettings: EmulationSettings = {};

  // Metadata
  isolatedContextName?: string;

  #dialogHandler: (dialog: Dialog) => void;
  #pageCloseHandler: () => void;

  #locatorClass: typeof Locator;
  #navigationTimeout: number;
  #config: ReadonlyServerConfig;

  constructor(
    target: Target,
    id: number,
    options: {
      config: ReadonlyServerConfig;
      locatorClass: typeof Locator;
      isolatedContextName?: string;
      navigationTimeout?: number;
    },
  ) {
    this.#config = options.config;
    this.#locatorClass = options.locatorClass;
    this.#navigationTimeout = options.navigationTimeout ?? NAVIGATION_TIMEOUT;
    this.target = target;
    this.id = id;
    this.isolatedContextName = options.isolatedContextName;
    this.#dialogHandler = (dialog: Dialog): void => {
      if (this.#session) {
        this.#session.dialog = dialog;
      }
    };
    this.#pageCloseHandler = (): void => {
      if (this.#closed || this.#disposed) {
        return;
      }
      if (this.target.type() === 'tab') {
        this.#pageClosed = !this.target.isUnloaded();
        this.#resetPageState();
      }
    };
  }

  #requireSession(): PageSession {
    if (!this.#session) {
      throw new Error(
        `McpPage (id=${this.id}) is not initialized. Call init() first.`,
      );
    }
    return this.#session;
  }

  get #hasNetworkBlockOrAllowlist(): boolean {
    return Boolean(
      this.#config.resolved.allowedUrlPattern ||
      this.#config.resolved.blockedUrlPattern,
    );
  }

  get pptrPage(): Page {
    return this.#requireSession().pptrPage;
  }

  get networkCollector(): NetworkCollector {
    return this.#requireSession().networkCollector;
  }

  set networkCollector(collector: NetworkCollector) {
    this.#requireSession().networkCollector = collector;
  }

  get consoleCollector(): ConsoleCollector {
    return this.#requireSession().consoleCollector;
  }

  url(): string {
    return this.#session?.pptrPage.url() || this.target.url();
  }

  get targetId(): string {
    // @ts-expect-error internal types
    const info: Protocol.Target.TargetInfo = this.target._getTargetInfo();
    return info.targetId;
  }

  /**
   * Returns the page title or an empty string if the target only has Chrome's
   * URL-based placeholder title.
   *
   * Puppeteer's cached target info is only refreshed by
   * `Target.targetInfoChanged`, which Chrome emits on navigation commit (before
   * the document title is known) but not on title changes. Callers should pass
   * fresh target info (e.g., from `Target.getTargets`) when available.
   */
  getTitle(freshTargetInfo?: Protocol.Target.TargetInfo): string {
    // @ts-expect-error internal types
    const cachedInfo: Protocol.Target.TargetInfo = this.target._getTargetInfo();
    const info = freshTargetInfo ?? cachedInfo;
    return isPlaceholderTitle(info.title, info.url) ? '' : info.title;
  }

  isUnloaded(): boolean {
    if (this.#closed || this.#disposed || this.#session) {
      return false;
    }
    return this.target.isUnloaded();
  }

  isClosed(): boolean {
    if (this.#closed || this.#disposed) {
      return true;
    }
    if (this.target.isUnloaded()) {
      return false;
    }
    if (this.#pageClosed) {
      return true;
    }
    if (this.#session) {
      return this.#session.pptrPage.isClosed();
    }
    return false;
  }

  async stopScreenRecorder(): Promise<StoppedScreencast | undefined> {
    const screenRecorder = this.getScreenRecorder();
    if (!screenRecorder) {
      return undefined;
    }
    this.setScreenRecorder(null);
    try {
      await screenRecorder.recorder.stop();
      return {filePath: screenRecorder.filePath};
    } catch (err) {
      logger?.('Failed to stop the screencast recording', err);
      return {
        filePath: screenRecorder.filePath,
        error: getErrorMessage(err) || 'Unknown error',
      };
    }
  }

  async close(): Promise<StoppedScreencast | undefined> {
    this.#closed = true;
    const stoppedScreencast = await this.stopScreenRecorder();
    this.dispose();
    await this.target.close();
    return stoppedScreencast;
  }

  async init(options?: {emulateFocus?: boolean}): Promise<void> {
    if (this.#disposed) {
      throw new Error(`McpPage (id=${this.id}) has already been disposed.`);
    }
    if (this.#pageClosed && !this.target.isUnloaded()) {
      throw new Error(`McpPage (id=${this.id}) is closed.`);
    }
    this.#pageClosed = false;
    if (!this.#initPromise) {
      this.#initPromise = this.#doInit().catch(err => {
        this.#initPromise = undefined;
        throw err;
      });
    }
    await this.#initPromise;
    // Discovery skips focus emulation, but a later page tool still needs it.
    if (
      options?.emulateFocus !== false &&
      !this.#disposed &&
      this.#session &&
      !this.#session.focusEmulationRequested
    ) {
      // Prevent duplicate requests while pending and after success.
      this.#session.focusEmulationRequested = true;
      this.#initFocusEmulationNoThrow();
    }
  }

  async #doInit(): Promise<void> {
    if (!this.#session) {
      const page = this.target.isUnloaded()
        ? await this.target.load()
        : ((await this.target.page()) ?? (await this.target.asPage()));
      if (!page) {
        throw new Error(
          `Failed to initialize Puppeteer Page for target ${this.target.url()}`,
        );
      }
      if (this.#disposed) {
        return;
      }
      const networkOverrideManager = new NetworkOverrideManager(
        page,
        this.#config,
      );
      page.on('dialog', this.#dialogHandler);
      page.on('close', this.#pageCloseHandler);
      page.on('framenavigatednewdocument', this.#onNewDocument);
      const networkCollector = new NetworkCollector(page, {
        maxNavigationSaved: this.#config.resolved.maxNavigationSaved,
      });
      const consoleCollector = new ConsoleCollector(
        page,
        collect => {
          return {
            console: event => {
              collect(event);
            },
            uncaughtError: event => {
              collect(event);
            },
            devtoolsAggregatedIssue: event => {
              collect(event);
            },
          };
        },
        {maxNavigationSaved: this.#config.resolved.maxNavigationSaved},
      );
      this.#session = {
        pptrPage: page,
        networkOverrideManager,
        networkCollector,
        consoleCollector,
        focusEmulationRequested: false,
        screenRecorder: null,
        webAuthnEnabled: false,
        runningPerformanceTrace: null,
      };
    }
    this.updateTimeouts();
    await Promise.all([
      this.#initDevToolsUniverseNoThrow(),
      this.#config.resolved.visualizeClicks
        ? this.syncInputVisualization()
        : undefined,
    ]);
  }

  #initFocusEmulationNoThrow(): void {
    const session = this.#session;
    if (!session) {
      return;
    }
    // Background pages need emulated focus for multi-agent workflows.
    void session.pptrPage.emulateFocusedPage(true).catch(error => {
      // Allow the next page operation to retry a transient failure.
      session.focusEmulationRequested = false;
      logger?.('Error turning on focused page emulation', error);
    });
  }

  async #initDevToolsUniverseNoThrow(): Promise<void> {
    const pageSession = this.#session;
    if (!pageSession || pageSession.devtoolsUniverse) {
      return undefined;
    }
    try {
      const cdpSession = await pageSession.pptrPage.createCDPSession();
      const devtoolsUniverse = await createTargetUniverse(cdpSession, {
        sourceMaps: this.#config.resolved.sourceMaps,
      });
      if (this.#disposed || this.#session !== pageSession) {
        devtoolsUniverse.universe.dispose();
        void devtoolsUniverse.session.detach().catch(e => {
          logger?.('Failed to detach DevTools session', e);
        });
        return;
      }
      pageSession.devtoolsUniverse = devtoolsUniverse;
    } catch (e) {
      logger?.('Failed to initialize DevTools universe', e);
    }
  }

  /**
   * Synchronizes click visualization on the initialized Puppeteer page.
   */
  async syncInputVisualization(): Promise<void> {
    const pageSession = this.#session;
    if (!pageSession || this.#disposed || pageSession.pptrPage.isClosed()) {
      return;
    }
    const enabled = this.#config.resolved.visualizeClicks;
    try {
      await pageSession.pptrPage.visualizeInput(
        enabled ? {clicks: true} : null,
      );
    } catch (err) {
      if (
        enabled &&
        !this.#disposed &&
        this.#session === pageSession &&
        !pageSession.pptrPage.isClosed()
      ) {
        await pageSession.pptrPage.visualizeInput(null).catch(() => {
          // Best-effort reset so future frames on this page do not inherit a
          // failing input visualization config on unsupported Chrome versions.
        });
      }
      if (
        !this.#disposed &&
        this.#session === pageSession &&
        !pageSession.pptrPage.isClosed()
      ) {
        logger?.(
          'Failed to set input visualization (requires Chrome 157+)',
          err,
        );
      }
    }
  }

  syncSourceMaps(): void {
    const devtoolsUniverse = this.#session?.devtoolsUniverse;
    if (!devtoolsUniverse) {
      return;
    }
    const sourceMaps = this.#config.resolved.sourceMaps;
    devtoolsUniverse.universe.settings
      .resolve(DevTools.SDKSettings.jsSourceMapsEnabledSettingDescriptor)
      .set(sourceMaps);
    devtoolsUniverse.universe.settings
      .resolve(DevTools.SDKSettings.cssSourceMapsEnabledSettingDescriptor)
      .set(sourceMaps);
  }

  get devtoolsUniverse(): TargetUniverse | undefined {
    return this.#session?.devtoolsUniverse;
  }

  /**
   * Makes the given logpoints the complete set of logpoints on the page, see
   * {@link LogpointManager.setLogpoints}. The manager is created on first
   * use, so an empty list on a page without logpoints is a no-op.
   */
  setLogpoints(logpoints: LogpointOptions[]): Promise<Logpoint[]> {
    let logpointManager = this.#session?.logpointManager;
    if (!logpointManager) {
      if (logpoints.length === 0) {
        return Promise.resolve([]);
      }
      const devtoolsUniverse = this.devtoolsUniverse;
      if (!devtoolsUniverse) {
        throw new Error(
          `DevTools universe is not available for page ${this.id ?? '?'}.`,
        );
      }
      logpointManager = new LogpointManager(devtoolsUniverse);
      this.#requireSession().logpointManager = logpointManager;
    }
    return logpointManager.setLogpoints(logpoints);
  }

  getWebAuthnAuthenticator():
    Omit<WebAuthnAuthenticatorState, 'credentials'> | undefined {
    const authenticator = this.#session?.webAuthnAuthenticator;
    return authenticator && {...authenticator.options};
  }

  async configureWebAuthn(
    config: WebAuthnAuthenticatorConfig,
  ): Promise<WebAuthnAuthenticatorState | undefined> {
    const model = this.devtoolsUniverse?.target.model(
      DevTools.WebAuthnModel.WebAuthnModel,
    );
    if (!model) {
      throw new Error(`WebAuthn is not available for page ${this.id}.`);
    }
    const session = this.#requireSession();
    const options = config.enabled
      ? this.#resolveWebAuthnOptions(config)
      : undefined;
    try {
      return await this.#applyWebAuthnConfig(model, session, options);
    } catch (error) {
      const orphan = session.webAuthnAuthenticator;
      session.webAuthnEnabled = false;
      session.webAuthnAuthenticator = undefined;
      if (orphan) {
        try {
          await model.removeAuthenticator(orphan.id);
        } catch {
          // Already gone, e.g. another client disabled the environment.
        }
      }
      throw new Error(
        `Failed to configure WebAuthn for page ${this.id}: ${getErrorMessage(error)}`,
        {cause: error},
      );
    }
  }

  #resolveWebAuthnOptions(
    config: WebAuthnAuthenticatorConfig,
  ): WebAuthnAuthenticator['options'] {
    const current = this.#session?.webAuthnAuthenticator?.options;
    const protocol = config.protocol ?? current?.protocol ?? 'ctap2';
    const transport = config.transport ?? current?.transport ?? 'internal';
    const isUserVerified =
      config.isUserVerified ?? current?.isUserVerified ?? true;
    if (protocol === 'u2f') {
      if (config.hasResidentKey || config.hasUserVerification) {
        throw new Error(
          `protocol 'u2f' does not support hasResidentKey or hasUserVerification. Set them to false or omit them.`,
        );
      }
      return {
        protocol,
        transport,
        hasResidentKey: false,
        hasUserVerification: false,
        isUserVerified,
      };
    }
    return {
      protocol,
      transport,
      hasResidentKey: config.hasResidentKey ?? current?.hasResidentKey ?? true,
      hasUserVerification:
        config.hasUserVerification ?? current?.hasUserVerification ?? true,
      isUserVerified,
    };
  }

  async #applyWebAuthnConfig(
    model: DevTools.WebAuthnModel.WebAuthnModel,
    session: PageSession,
    options: WebAuthnAuthenticator['options'] | undefined,
  ): Promise<WebAuthnAuthenticatorState | undefined> {
    if (!options) {
      session.webAuthnAuthenticator = undefined;
      session.webAuthnEnabled = false;
      await model.setVirtualAuthEnvEnabled(false);
      return undefined;
    }
    if (!session.webAuthnEnabled) {
      await model.setVirtualAuthEnvEnabled(true, false);
      session.webAuthnEnabled = true;
    }

    const current = session.webAuthnAuthenticator;
    let authenticator = current;
    if (
      !authenticator ||
      WEBAUTHN_CREATION_OPTIONS.some(
        key => options[key] !== authenticator?.options[key],
      )
    ) {
      if (authenticator) {
        await model.removeAuthenticator(authenticator.id);
        session.webAuthnAuthenticator = undefined;
      }
      const id = await model.addAuthenticator({
        ...options,
        protocol: WEBAUTHN_PROTOCOLS[options.protocol],
        transport: WEBAUTHN_TRANSPORTS[options.transport],
        automaticPresenceSimulation: true,
      });
      authenticator = {id, options};
      session.webAuthnAuthenticator = authenticator;
    } else if (
      options.isUserVerified !== authenticator.options.isUserVerified
    ) {
      await model.setUserVerified(authenticator.id, options.isUserVerified);
      authenticator.options.isUserVerified = options.isUserVerified;
    }

    const credentials = await model.getCredentials(authenticator.id);
    return {
      ...authenticator.options,
      credentials: credentials.map(credential => ({
        credentialId: credential.credentialId,
        rpId: credential.rpId,
        isResidentCredential: credential.isResidentCredential,
        userName: credential.userName,
        signCount: credential.signCount,
      })),
    };
  }

  getDialog(): Dialog | undefined {
    if (this.#session?.dialog?.handled) {
      this.#session.dialog = undefined;
    }
    return this.#session?.dialog;
  }

  clearDialog(): void {
    if (this.#session) {
      this.#session.dialog = undefined;
    }
  }

  getScreenRecorder(): ScreenRecorderData | null {
    return this.#session?.screenRecorder ?? null;
  }

  setScreenRecorder(data: ScreenRecorderData | null): void {
    if (data === null) {
      if (this.#session) {
        this.#session.screenRecorder = null;
      }
      return;
    }
    this.#requireSession().screenRecorder = data;
  }

  getRunningPerformanceTrace(): RunningPerformanceTrace | null {
    return this.#session?.runningPerformanceTrace ?? null;
  }

  setRunningPerformanceTrace(trace: RunningPerformanceTrace | null): void {
    if (trace === null) {
      if (this.#session) {
        this.#session.runningPerformanceTrace = null;
      }
      return;
    }
    this.#requireSession().runningPerformanceTrace = trace;
  }

  throwIfDialogOpen(): void {
    const dialog = this.getDialog();
    if (dialog) {
      throw new Error(
        `A dialog is open (${dialog.type()}: ${dialog.message()}).`,
      );
    }
  }

  #getDebuggingWebMcpToolGroups(): ToolGroups {
    const webmcpTools = this.pptrPage.webmcp
      .tools()
      .filter(isDebuggingWebMcpTool);
    if (webmcpTools.length === 0) {
      return [];
    }
    return [
      {
        name: 'WebMCP Tools',
        description: 'Tools exposed via WebMCP',
        tools: webmcpTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: structuredClone(tool.inputSchema ?? {}),
        })),
      },
    ];
  }

  async discoverThirdPartyDeveloperTools(): Promise<ToolGroups> {
    // Check if there is a `devtoolstooldiscovery` event listener
    using windowHandle = await this.pptrPage.evaluateHandle(() => window);
    // @ts-expect-error internal API
    const client = this.pptrPage._client();
    const {listeners = []}: {listeners?: Protocol.DOMDebugger.EventListener[]} =
      await client.send('DOMDebugger.getEventListeners', {
        objectId: windowHandle.remoteObject().objectId,
      });
    if (listeners.find(l => l.type === 'devtoolstooldiscovery') === undefined) {
      return this.#getDebuggingWebMcpToolGroups();
    }

    const eventToolGroups = await this.pptrPage.evaluate(() => {
      if (window.__dtmcp) {
        window.__dtmcp.toolGroups = [];
      }
      return new Promise<ToolGroups>(resolve => {
        const event = new CustomEvent('devtoolstooldiscovery');
        const groups: ToolGroups = [];
        // @ts-expect-error Adding custom property
        event.respondWith = toolGroup => {
          if (!window.__dtmcp) {
            window.__dtmcp = {};
          }
          if (!window.__dtmcp.toolGroups) {
            window.__dtmcp.toolGroups = [];
          }

          if (
            typeof toolGroup.name !== 'string' ||
            (toolGroup.description &&
              typeof toolGroup.description !== 'string') ||
            !Array.isArray(toolGroup.tools)
          ) {
            console.error('Invalid toolGroup:', toolGroup);
            return;
          }
          for (const tool of toolGroup.tools) {
            if (
              typeof tool.name !== 'string' ||
              typeof tool.description !== 'string' ||
              typeof tool.inputSchema !== 'object' ||
              typeof tool.execute !== 'function'
            ) {
              console.error('Invalid tool:', tool);
              return;
            }
          }

          window.__dtmcp.toolGroups.push(toolGroup);

          // When receiving a toolGroup for the first time, expose a simple execution helper
          if (!window.__dtmcp.executeTool) {
            window.__dtmcp.executeTool = async (toolName, args) => {
              if (
                !window.__dtmcp?.toolGroups ||
                window.__dtmcp.toolGroups.length === 0
              ) {
                throw new Error('No tools found on the page');
              }
              for (const group of window.__dtmcp.toolGroups) {
                const tool = group.tools?.find(t => t.name === toolName);
                if (tool) {
                  return await tool.execute(args);
                }
              }
              throw new Error(`Tool ${toolName} not found`);
            };
          }

          groups.push(toolGroup);
        };
        window.dispatchEvent(event);
        // If at least one toolGroup was added synchronously, resolve with the array.
        // Otherwise, use setTimeout to allow for any microtask/asynchronous respondWith calls, or resolve with an empty array.
        if (groups.length > 0) {
          resolve(groups);
        } else {
          setTimeout(() => {
            if (groups.length > 0) {
              resolve(groups);
            } else {
              resolve([]);
            }
          }, 0);
        }
      });
    });

    for (const group of eventToolGroups) {
      for (const tool of group.tools ?? []) {
        replaceHtmlElementsWithUids(tool.inputSchema);
      }
    }

    return [...this.#getDebuggingWebMcpToolGroups(), ...eventToolGroups];
  }

  getWebMcpTools(): WebMCPTool[] {
    return this.pptrPage.webmcp
      .tools()
      .filter(tool => !isDebuggingWebMcpTool(tool));
  }

  resolveCdpRequestId(cdpRequestId: string): number | undefined {
    if (!cdpRequestId) {
      logger?.('no network request');
      return;
    }
    const request = this.networkCollector.find(request => {
      // @ts-expect-error id is internal.
      return request.id === cdpRequestId;
    });
    if (!request) {
      logger?.('no network request for ' + cdpRequestId);
      return;
    }
    return this.networkCollector.getIdForResource(request);
  }

  resolveReqidToCdpRequestId(reqid: number): string | undefined {
    const request = this.networkCollector.getById(reqid);
    if (!request) {
      return undefined;
    }
    // @ts-expect-error id is internal.
    return request.id;
  }

  getNetworkRequests(includePreservedRequests?: boolean): HTTPRequest[] {
    return this.networkCollector.getData(includePreservedRequests);
  }

  get commentBridge(): DevToolsCommentBridge | undefined {
    return this.#session?.commentBridge;
  }

  disposeCommentBridge(): void {
    if (!this.#session) {
      return;
    }
    this.#session.commentBridge?.dispose();
    this.#session.commentBridge = undefined;
  }

  /**
   * Returns the comment bridge attached to the DevTools page, or undefined if
   * the DevTools page does not support DevTools comments.
   */
  async ensureDevToolsCommentBridge(
    devtoolsPage: Page,
  ): Promise<DevToolsCommentBridge | undefined> {
    const session = this.#requireSession();
    if (!session.commentBridge) {
      session.commentBridge = new DevToolsCommentBridge();
    }
    const bridge = session.commentBridge;
    const attached = await bridge.attach(devtoolsPage);
    if (this.#session !== session || session.commentBridge !== bridge) {
      bridge.dispose();
      return undefined;
    }
    return attached ? bridge : undefined;
  }

  async getDevToolsPage(): Promise<Page | undefined> {
    try {
      if (await this.pptrPage.hasDevTools()) {
        return await this.pptrPage.openDevTools();
      }
      return undefined;
    } catch {
      // Prior to Chrome 144.0.7559.59, the command fails,
      // Some Electron apps still use older version
      // Fall back to not exposing DevTools at all.
      return undefined;
    }
  }

  /**
   * Opens the DevTools window and waits until the DevTools frontend creates
   * its universe, which also creates the CD4A bridge when it is enabled.
   */
  async openDevTools(): Promise<Page> {
    const devtoolsPage = await this.pptrPage.openDevTools();
    try {
      await devtoolsPage.waitForFunction(() => Boolean(window.universe), {
        timeout: DEVTOOLS_UNIVERSE_TIMEOUT_MS,
      });
    } catch (e) {
      logger?.(
        `DevTools might not have loaded completely within ${DEVTOOLS_UNIVERSE_TIMEOUT_MS / 1000} seconds`,
        e,
      );
    }
    return devtoolsPage;
  }

  getConsoleData(
    includePreservedMessages?: boolean,
  ): Array<ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError> {
    return this.consoleCollector.getData(includePreservedMessages);
  }

  getConsoleMessageById(
    id: number,
  ): ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError {
    return this.consoleCollector.getById(id);
  }

  getLatestConsoleMessageId(): number {
    const latest = this.consoleCollector.getData(true).at(-1);
    return latest ? this.consoleCollector.getIdForResource(latest) : 0;
  }

  getConsoleDataAfter(
    id: number,
  ): Array<ConsoleMessage | Error | DevTools.AggregatedIssue | UncaughtError> {
    return this.consoleCollector
      .getData(true)
      .filter(item => this.consoleCollector.getIdForResource(item) > id);
  }

  getNetworkRequestById(reqid: number): HTTPRequest {
    return this.networkCollector.getById(reqid);
  }

  get networkConditions(): string | null {
    return this.emulationSettings.networkConditions ?? null;
  }

  get cpuThrottlingRate(): number {
    return this.emulationSettings.cpuThrottlingRate ?? 1;
  }

  get geolocation(): GeolocationOptions | null {
    return this.emulationSettings.geolocation ?? null;
  }

  get viewport(): Viewport | null {
    return this.emulationSettings.viewport ?? null;
  }

  get userAgent(): string | null {
    return this.emulationSettings.userAgent ?? null;
  }

  get colorScheme(): 'dark' | 'light' | null {
    return this.emulationSettings.colorScheme ?? null;
  }

  get forcedColors(): ForcedColors | null {
    return this.emulationSettings.forcedColors ?? null;
  }

  get prefersContrast(): PrefersContrast | null {
    return this.emulationSettings.prefersContrast ?? null;
  }

  get prefersReducedMotion(): PrefersReducedMotion | null {
    return this.emulationSettings.prefersReducedMotion ?? null;
  }

  // Public for testability: tests spy on this method to verify throttle multipliers.
  createWaitForHelper(
    cpuMultiplier: number,
    networkMultiplier: number,
  ): WaitForHelper {
    return new WaitForHelper(this.pptrPage, cpuMultiplier, networkMultiplier);
  }

  waitForEventsAfterAction(
    action: (signal: AbortSignal) => Promise<unknown>,
    options?: WaitForHelperOptions,
  ): Promise<WaitForEventsResult> {
    const helper = this.createWaitForHelper(
      this.cpuThrottlingRate,
      getNetworkMultiplierFromString(this.networkConditions),
    );
    return helper.waitForEventsAfterAction(action, options);
  }

  #onNewDocument = (frame: Frame): void => {
    if (frame === this.#session?.pptrPage.mainFrame()) {
      this.#clearSnapshot();
    }
  };

  #clearSnapshot(): void {
    this.textSnapshot = null;
    this.uniqueBackendNodeIdToMcpId.clear();
    for (const handle of this.extraHandles) {
      void handle.dispose().catch(error => {
        logger?.('Failed to dispose a retained snapshot element', error);
      });
    }
    this.extraHandles = [];
  }

  #cleanupPageResources(): void {
    this.#clearSnapshot();
    const session = this.#session;
    this.#session = undefined;
    if (!session) {
      return;
    }
    session.commentBridge?.dispose();
    if (session.screenRecorder) {
      const {recorder} = session.screenRecorder;
      void recorder.stop().catch(e => {
        logger?.('Failed to stop screencast recording on dispose', e);
      });
    }
    session.pptrPage.off('dialog', this.#dialogHandler);
    session.pptrPage.off('close', this.#pageCloseHandler);
    session.pptrPage.off('framenavigatednewdocument', this.#onNewDocument);
    void session.networkOverrideManager.dispose();
    session.networkCollector.dispose();
    session.consoleCollector.dispose();
    session.logpointManager?.dispose();
    const devtoolsUniverse = session.devtoolsUniverse;
    devtoolsUniverse?.universe.dispose();
    void devtoolsUniverse?.session.detach().catch(e => {
      logger?.('Failed to detach DevTools session', e);
    });
  }

  #resetPageState(): void {
    this.#cleanupPageResources();
    this.#initPromise = undefined;
    this.emulationSettings = {};
  }

  dispose(): void {
    this.#disposed = true;
    this.#cleanupPageResources();
  }

  async mockNetwork(input: NetworkMockInput): Promise<NetworkOverride> {
    const manager = await this.#getNetworkOverrideManagerForChanges();
    return await manager.mock(input);
  }

  async #getNetworkOverrideManagerForChanges(): Promise<NetworkOverrideManager> {
    if (this.#session?.runningPerformanceTrace) {
      throw new Error(
        'Cannot change network mocks while a performance trace is running.',
      );
    }
    await this.init();
    return this.#requireSession().networkOverrideManager;
  }

  listNetworkMocks(filter?: NetworkMockFilter): NetworkOverride[] {
    return this.#session?.networkOverrideManager.list(filter) ?? [];
  }

  async removeNetworkMocks(filter: NetworkMockFilter): Promise<number> {
    const manager = await this.#getNetworkOverrideManagerForChanges();
    return await manager.remove(filter);
  }

  async executeThirdPartyDeveloperTool(
    toolName: string,
    params: Record<string, unknown>,
    response: Response,
    options?: {signal?: AbortSignal},
  ): Promise<void> {
    const webmcpTool = this.pptrPage.webmcp
      .tools()
      .find(t => t.name === toolName && isDebuggingWebMcpTool(t));
    if (webmcpTool) {
      const {status, output, errorText, exception} = await webmcpTool.execute(
        params,
        {signal: options?.signal},
      );
      if (status !== 'Completed') {
        const error = exception?.description ?? exception?.value ?? errorText;
        throw new Error(
          error ? String(error) : `Tool execution failed: ${status}`,
        );
      }
      if (output !== undefined) {
        response.appendResponseLine(JSON.stringify(output, null, 2));
      } else {
        response.appendResponseLine('Tool returned no result.');
      }
      return;
    }

    // Creates array of ElementHandles from the UIDs in the params.
    // We do not replace the uids with the ElementsHandles yet, because
    // the `evaluate` function only turns them into DOM elements if they
    // are passed as non-nested arguments.
    const handles: ElementHandle[] = [];
    for (const value of Object.values(params)) {
      if (
        value instanceof Object &&
        'uid' in value &&
        typeof value.uid === 'string' &&
        Object.keys(value).length === 1
      ) {
        handles.push(await this.getElementByUid(value.uid));
      }
    }

    const result = await this.pptrPage.evaluate(
      async (name, args, ...elements) => {
        // Replace the UIDs with DOM elements.
        for (const [key, value] of Object.entries(args)) {
          if (
            value instanceof Object &&
            'uid' in value &&
            typeof value.uid === 'string' &&
            Object.keys(value).length === 1
          ) {
            args[key] = elements.shift();
          }
        }

        if (!window.__dtmcp?.executeTool) {
          throw new Error('No tools found on the page');
        }

        const toolResult = await window.__dtmcp.executeTool(name, args);

        const stashedElements: Element[] = [];

        const stashDOMElement = (el: Element): {stashedId: string} => {
          stashedElements.push(el);
          return {
            stashedId: `stashed-${stashedElements.length - 1}`,
          };
        };

        const ancestors = new Set<unknown>();
        // Recursively walks the tool result:
        // - Replaces DOM elements with an ID and stashes the DOM element on the window object
        // - Replaces non-plain objects with a string representation of the object
        // - Replaces circular references with the string '<Circular reference>'
        // - Replaces functions with the string '<Function object>'
        // - Replaces symbols and bigints with their string representation
        const processToolResult = (data: unknown): unknown => {
          // 1. Handle DOM Elements
          if (data instanceof Element) {
            return stashDOMElement(data);
          }

          // 2. Handle Arrays
          if (Array.isArray(data)) {
            if (ancestors.has(data)) {
              return '<Circular reference>';
            }
            ancestors.add(data);
            try {
              return data.map((item: unknown) => processToolResult(item));
            } finally {
              ancestors.delete(data);
            }
          }

          // 3. Handle Objects
          if (data !== null && typeof data === 'object') {
            const proto = Object.getPrototypeOf(data);
            // If not a plain object, return a string representation of the object
            if (proto !== null && proto !== Object.prototype) {
              return `<${data.constructor?.name || 'Object'} instance>`;
            }

            if (ancestors.has(data)) {
              return '<Circular reference>';
            }
            ancestors.add(data);
            try {
              const processedObj: Record<string, unknown> = {};
              for (const [key, value] of Object.entries(data)) {
                processedObj[key] = processToolResult(value);
              }
              return processedObj;
            } finally {
              ancestors.delete(data);
            }
          }

          // 4. Handle Functions
          if (typeof data === 'function') {
            return '<Function object>';
          }

          // 5. Handle Symbols and BigInts (not JSON/CDP-by-value serializable)
          if (typeof data === 'symbol') {
            return data.toString();
          }
          if (typeof data === 'bigint') {
            return `${data.toString()}n`;
          }

          // 6. Return primitives (strings, numbers, booleans, undefined, null) as-is
          return data;
        };

        const processed = processToolResult(toolResult);
        const serialized =
          processed !== undefined ? JSON.stringify(processed) : undefined;
        if (stashedElements.length > 0) {
          window.__dtmcp.stashedElements = stashedElements;
        }
        return {
          result: serialized,
          stashed: stashedElements.length,
        };
      },
      toolName,
      params,
      ...handles,
    );

    const elementHandles: ElementHandle[] = [];
    if (result.stashed > 0) {
      try {
        for (let i = 0; i < result.stashed; i++) {
          const elementHandle = await this.pptrPage.evaluateHandle(index => {
            const el = window.__dtmcp?.stashedElements?.[index];
            if (!el) {
              throw new Error(`Stashed element at index ${index} not found`);
            }
            return el;
          }, i);
          elementHandles.push(elementHandle);
        }
      } finally {
        try {
          await this.pptrPage.evaluate(() => {
            if (window.__dtmcp) {
              window.__dtmcp.stashedElements = undefined;
            }
          });
        } catch (error) {
          logger?.('Failed to clean up stashed elements', error);
        }
      }
    }

    if (elementHandles.length) {
      using stack = new DisposableStack();
      for (const handle of this.extraHandles) {
        stack.use(handle);
      }
      this.textSnapshot = await TextSnapshot.create(this, {
        extraHandles: elementHandles,
      });
      response.includeSnapshot();
    }

    const cdpElementIds = await Promise.all(
      elementHandles.map(async (elementHandle, index) => {
        const backendNodeId = await elementHandle.backendNodeId();
        if (!backendNodeId) {
          logger?.(
            `No backendNodeId for stashed DOM element with index ${index}`,
          );
          return `stashed-${index}`;
        }
        const cdpElementId =
          this.textSnapshot?.resolveCdpElementId(backendNodeId);
        if (!cdpElementId) {
          logger?.(
            `Could not get cdpElementId for backend node ${backendNodeId}`,
          );
          return `stashed-${index}`;
        }
        return cdpElementId;
      }),
    );

    const recursivelyReplaceStashedElements = (node: unknown): unknown => {
      if (Array.isArray(node)) {
        return node.map(x => recursivelyReplaceStashedElements(x));
      }
      if (node !== null && typeof node === 'object') {
        if (
          'stashedId' in node &&
          typeof node.stashedId === 'string' &&
          node.stashedId.startsWith('stashed-') &&
          Object.keys(node).length === 1
        ) {
          const index = parseInt(node.stashedId.split('-')[1], 10);
          return {uid: cdpElementIds[index]};
        }
        const resultObj: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node)) {
          resultObj[key] = recursivelyReplaceStashedElements(value);
        }
        return resultObj;
      }
      return node;
    };

    if (result.result !== undefined) {
      const parsedResult: unknown = JSON.parse(result.result);
      const resultWithUids = recursivelyReplaceStashedElements(parsedResult);
      response.appendResponseLine(JSON.stringify(resultWithUids, null, 2));
    } else {
      response.appendResponseLine('Tool returned no result.');
    }
  }

  async getElementByUid(uid: string): Promise<ElementHandle<Element>> {
    if (!this.textSnapshot) {
      throw new Error(
        `No snapshot found for page ${this.id ?? '?'}. Use take_snapshot to capture one.`,
      );
    }
    const node = this.textSnapshot.idToNode.get(uid);
    if (!node) {
      throw new Error(`Element uid "${uid}" not found on page ${this.id}.`);
    }
    return await this.#resolveElementHandle(node, uid);
  }

  async #resolveElementHandle(
    node: TextSnapshotNode,
    uid: string,
  ): Promise<ElementHandle<Element>> {
    const message = `Element with uid ${uid} no longer exists on the page.`;
    try {
      const handle = await node.elementHandle();
      if (!handle) {
        throw new Error(message);
      }
      return handle;
    } catch (error) {
      throw new Error(message, {
        cause: error,
      });
    }
  }

  getAXNodeByUid(uid: string): TextSnapshotNode | undefined {
    return this.textSnapshot?.idToNode.get(uid);
  }

  async resolveBackendNodeId(
    backendNodeId: number,
  ): Promise<string | undefined> {
    let id = this.textSnapshot?.resolveCdpElementId(backendNodeId);
    if (id) {
      return id;
    }
    this.textSnapshot = await TextSnapshot.create(this, {
      verbose: this.textSnapshot?.verbose ?? false,
    });
    id = this.textSnapshot.resolveCdpElementId(backendNodeId);
    if (!id && !this.textSnapshot.verbose) {
      this.textSnapshot = await TextSnapshot.create(this, {
        verbose: true,
      });
      id = this.textSnapshot.resolveCdpElementId(backendNodeId);
    }
    return id;
  }

  async resolveUidToBackendNodeId(
    uid: string,
  ): Promise<{backendNodeId: number; targetId?: string} | undefined> {
    const target = this.#session?.pptrPage.target();
    const targetId =
      target && '_targetId' in target && typeof target._targetId === 'string'
        ? target._targetId
        : undefined;
    const node = this.getAXNodeByUid(uid);
    if (node?.backendNodeId !== undefined) {
      return {backendNodeId: node.backendNodeId, targetId};
    }
    try {
      const handle = await this.getElementByUid(uid);
      const backendNodeId = await handle.backendNodeId();
      return backendNodeId ? {backendNodeId, targetId} : undefined;
    } catch {
      return undefined;
    }
  }

  async getCssStylesForUid(uid: string): Promise<ElementCssStyles> {
    if (!this.textSnapshot) {
      throw new Error(
        `No snapshot found for page ${this.id ?? '?'}. Use take_snapshot to capture one.`,
      );
    }
    const node = this.textSnapshot.idToNode.get(uid);
    if (!node) {
      throw new Error(`Element uid "${uid}" not found on page ${this.id}.`);
    }

    const backendNodeId = node.backendNodeId;
    if (!isBackendNodeId(backendNodeId)) {
      throw new Error(
        `Failed to resolve backend node ID for element with uid "${uid}".`,
      );
    }

    const devtoolsUniverse = this.#session?.devtoolsUniverse;
    if (!devtoolsUniverse) {
      throw new Error(
        `DevTools universe is not available for page ${this.id ?? '?'}.`,
      );
    }

    const targetManager = devtoolsUniverse.universe.context.get(
      DevTools.TargetManager,
    );
    let domNode: DevTools.DOMModel.DOMNode | undefined;
    let cssModel: DevTools.CSSModel.CSSModel | null = null;

    for (const dom of targetManager.models(DevTools.DOMModel.DOMModel)) {
      const nodeMap = await dom.pushNodesByBackendIdsToFrontend(
        new Set([backendNodeId]),
      );
      const frontendNode = nodeMap?.get(backendNodeId);
      if (frontendNode) {
        domNode = frontendNode;
        cssModel = dom.target().model(DevTools.CSSModel.CSSModel);
        break;
      }
    }

    if (!domNode || !cssModel) {
      throw new Error(
        `Element with uid "${uid}" was detached or no longer exists on the page. Please take a new snapshot with take_snapshot.`,
      );
    }

    const targetElement = domNode.enclosingElementOrSelf();
    if (!targetElement) {
      throw new Error(
        `Element with uid "${uid}" is not an element node and has no parent element.`,
      );
    }

    const [matchedStyles, computedStyles] = await Promise.all([
      cssModel.getMatchedStyles(targetElement.id),
      cssModel.getComputedStyle(targetElement.id),
    ]);
    if (!matchedStyles) {
      throw new Error(
        `Could not retrieve matched styles for element with uid "${uid}".`,
      );
    }
    if (!computedStyles) {
      logger?.(
        `Could not retrieve computed styles for element with uid ${uid}.`,
      );
    }

    return {matchedStyles, computedStyles};
  }

  async getDevToolsData(): Promise<DevToolsData> {
    try {
      logger?.('Getting DevTools UI data');
      const devtoolsPage = await this.getDevToolsPage();
      if (!devtoolsPage) {
        logger?.('No DevTools page detected');
        return {};
      }
      if (this.#config.resolved.devtoolsComments) {
        await this.ensureDevToolsCommentBridge(devtoolsPage);
      }
      const {cdpRequestId, cdpBackendNodeId} = await devtoolsPage.evaluate(
        async () => {
          // @ts-expect-error no types
          const UI = await import('/bundled/ui/legacy/legacy.js');
          // @ts-expect-error no types
          const SDK = await import('/bundled/core/sdk/sdk.js');
          const request = UI.Context.Context.instance().flavor(
            SDK.NetworkRequest.NetworkRequest,
          );
          const node = UI.Context.Context.instance().flavor(
            SDK.DOMModel.DOMNode,
          );
          return {
            cdpRequestId: request?.requestId(),
            cdpBackendNodeId: node?.backendNodeId(),
          };
        },
      );
      return {cdpBackendNodeId, cdpRequestId};
    } catch (err) {
      logger?.('error getting devtools data', err);
    }
    return {};
  }

  async restoreEmulation(): Promise<void> {
    const currentSetting = this.emulationSettings;
    const {viewport} = currentSetting;
    if (viewport) {
      // Lighthouse's CDP session replaces the device metrics override and
      // clears it on detach, and Chrome ignores an override identical to the
      // last one this session sent. A different width first makes the real
      // call take effect without a reload (`isMobile` and `hasTouch` stay the
      // same). This also runs after snapshot audits and fires a resize event,
      // so do not remove it as redundant.
      await this.pptrPage.setViewport({
        ...viewport,
        width: Math.max(1, viewport.width - 1),
      });
    }
    await this.emulate(currentSetting);
  }

  async #emulateMediaFeatures(settings: EmulationSettings): Promise<void> {
    // `page.emulateMediaFeatures` replaces all previously emulated media
    // features, so every supported feature is sent on each call. An empty
    // value disables the override for that feature.
    await this.pptrPage.emulateMediaFeatures([
      {name: 'prefers-color-scheme', value: settings.colorScheme ?? ''},
      {name: 'forced-colors', value: settings.forcedColors ?? ''},
      {name: 'prefers-contrast', value: settings.prefersContrast ?? ''},
      {
        name: 'prefers-reduced-motion',
        value: settings.prefersReducedMotion ?? '',
      },
    ]);
  }

  async emulate(options: {
    networkConditions?: string;
    cpuThrottlingRate?: number;
    geolocation?: GeolocationOptions;
    userAgent?: string;
    colorScheme?: 'dark' | 'light' | 'auto';
    forcedColors?: ForcedColors | 'auto';
    prefersContrast?: PrefersContrast | 'auto';
    prefersReducedMotion?: PrefersReducedMotion | 'auto';
    viewport?: Viewport;
    extraHttpHeaders?: Record<string, string> | undefined;
  }): Promise<void> {
    const page = this.pptrPage;
    const newSettings: EmulationSettings = {...this.emulationSettings};

    // Skip network emulation if blocklist/allowlist is configured, as it conflicts with blocking rules in Puppeteer.
    if (this.#hasNetworkBlockOrAllowlist) {
      if (options.networkConditions !== undefined) {
        throw new Error(
          'Network throttling is not supported when network blocking (allowlist/blocklist) is configured.',
        );
      }
    } else if (!options.networkConditions) {
      await page.emulateNetworkConditions(null);
      delete newSettings.networkConditions;
    } else if (options.networkConditions === 'Offline') {
      await page.emulateNetworkConditions({
        offline: true,
        download: 0,
        upload: 0,
        latency: 0,
      });
      newSettings.networkConditions = 'Offline';
    } else if (options.networkConditions in PredefinedNetworkConditions) {
      const networkCondition =
        PredefinedNetworkConditions[
          options.networkConditions as keyof typeof PredefinedNetworkConditions
        ];
      await page.emulateNetworkConditions(networkCondition);
      newSettings.networkConditions = options.networkConditions;
    }

    const secondarySession = this.devtoolsUniverse?.session;
    if (!options.cpuThrottlingRate) {
      await page.emulateCPUThrottling(1);
      if (secondarySession) {
        await secondarySession.send('Emulation.setCPUThrottlingRate', {
          rate: 1,
        });
      }
      delete newSettings.cpuThrottlingRate;
    } else {
      await page.emulateCPUThrottling(options.cpuThrottlingRate);
      if (secondarySession) {
        await secondarySession.send('Emulation.setCPUThrottlingRate', {
          rate: options.cpuThrottlingRate,
        });
      }
      newSettings.cpuThrottlingRate = options.cpuThrottlingRate;
    }

    if (!options.geolocation) {
      await page.setGeolocation(null);
      delete newSettings.geolocation;
    } else {
      await page.setGeolocation(options.geolocation);
      newSettings.geolocation = options.geolocation;
    }

    if (!options.userAgent) {
      await page.setUserAgent({userAgent: undefined});
      delete newSettings.userAgent;
    } else {
      await page.setUserAgent({userAgent: options.userAgent});
      newSettings.userAgent = options.userAgent;
    }

    if (!options.colorScheme || options.colorScheme === 'auto') {
      delete newSettings.colorScheme;
    } else {
      newSettings.colorScheme = options.colorScheme;
    }

    if (!options.forcedColors || options.forcedColors === 'auto') {
      delete newSettings.forcedColors;
    } else {
      newSettings.forcedColors = options.forcedColors;
    }

    if (!options.prefersContrast || options.prefersContrast === 'auto') {
      delete newSettings.prefersContrast;
    } else {
      newSettings.prefersContrast = options.prefersContrast;
    }

    if (
      !options.prefersReducedMotion ||
      options.prefersReducedMotion === 'auto'
    ) {
      delete newSettings.prefersReducedMotion;
    } else {
      newSettings.prefersReducedMotion = options.prefersReducedMotion;
    }

    await this.#emulateMediaFeatures(newSettings);

    if (!options.viewport) {
      delete newSettings.viewport;
    } else {
      const defaults = {
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
        isLandscape: false,
      };
      newSettings.viewport = {...defaults, ...options.viewport};
    }

    if (options.extraHttpHeaders !== undefined) {
      await page.setExtraHTTPHeaders(options.extraHttpHeaders);
      newSettings.extraHttpHeaders = options.extraHttpHeaders;
      if (Object.keys(options.extraHttpHeaders).length === 0) {
        delete newSettings.extraHttpHeaders;
      }
    }

    const previousViewport = this.emulationSettings.viewport;
    this.emulationSettings = Object.keys(newSettings).length ? newSettings : {};

    this.updateTimeouts();

    // This should happen after updating the page timeouts.
    // Setting the viewport can trigger a reload which we don't want to timeout.
    try {
      await page.setViewport(newSettings.viewport ?? null);
    } catch (error) {
      if (previousViewport) {
        newSettings.viewport = previousViewport;
      } else {
        delete newSettings.viewport;
      }
      this.emulationSettings = Object.keys(newSettings).length
        ? newSettings
        : {};
      throw error;
    }
  }

  async clearNetworkConditions(): Promise<void> {
    if (!this.emulationSettings.networkConditions) {
      return;
    }
    await this.#session?.pptrPage.emulateNetworkConditions(null);
    delete this.emulationSettings.networkConditions;
    this.updateTimeouts();
  }

  updateTimeouts(): void {
    if (!this.#session) {
      return;
    }
    // For waiters 5sec timeout should be sufficient.
    // Increased in case we throttle the CPU
    const cpuMultiplier = this.cpuThrottlingRate;
    this.pptrPage.setDefaultTimeout(DEFAULT_TIMEOUT * cpuMultiplier);
    // 10sec should be enough for the load event to be emitted during
    // navigations.
    // Increased in case we throttle the network requests or the CPU
    const networkMultiplier = getNetworkMultiplierFromString(
      this.networkConditions,
    );
    this.pptrPage.setDefaultNavigationTimeout(
      this.#navigationTimeout * networkMultiplier * cpuMultiplier,
    );
  }

  waitForTextOnPage(
    text: string[],
    options: {timeout?: number; visible?: boolean} = {},
  ): Promise<Element> {
    const {timeout, visible} = options;
    const page = this.pptrPage;
    const initialFrames = page.frames();
    const observedFrames = new Set(initialFrames);
    const controller = new AbortController();
    const selectors = textSelectors(text);

    const locatorForFrames = (frames: Frame[]): Locator<Element> =>
      this.#locatorClass.race(
        frames.flatMap(frame =>
          selectors.map(selector => {
            const locator = frame.locator(selector);
            return visible ? locator.setVisibility('visible') : locator;
          }),
        ),
      );

    let initialLocator = locatorForFrames(initialFrames);
    if (timeout) {
      initialLocator = initialLocator.setTimeout(timeout);
    }

    return new Promise<Element>((resolve, reject) => {
      let settled = false;
      const cleanup = (): boolean => {
        if (settled) {
          return false;
        }
        settled = true;
        page.off('frameattached', onFrameAttached);
        controller.abort();
        return true;
      };
      const finish = (element: Element): void => {
        if (cleanup()) {
          resolve(element);
        }
      };
      const fail = (error: unknown): void => {
        if (cleanup()) {
          reject(error);
        }
      };
      const onFrameAttached = (frame: Frame): void => {
        if (observedFrames.has(frame)) {
          return;
        }
        observedFrames.add(frame);
        // The initial locator race does not include frames added later.
        // Watch each new frame until the initial race resolves or times out.
        // A timeout of 0 disables the frame timer; controller.abort() stops it.
        void locatorForFrames([frame])
          .setTimeout(0)
          .wait({signal: controller.signal})
          .then(finish, error => {
            if (controller.signal.aborted) {
              return;
            }
            logger?.('Failed to wait for text in an attached frame', error);
          });
      };

      page.on('frameattached', onFrameAttached);
      void initialLocator.wait({signal: controller.signal}).then(finish, fail);
    });
  }

  async waitForTextToDisappear(
    text: string[],
    options: {timeout?: number; visible?: boolean} = {},
  ): Promise<void> {
    const timeoutMs = options.timeout || this.pptrPage.getDefaultTimeout();
    const timeoutMessage = `Timed out after ${timeoutMs}ms waiting for text ${JSON.stringify(text)} to disappear`;
    const deadline = Date.now() + timeoutMs;
    const selectors = textSelectors(text);
    const visible = options.visible ?? false;
    const pollIntervalMs = 100;

    const remainingMs = (): number => Math.max(0, deadline - Date.now());

    const isMatchingInFrame = async (frame: Frame): Promise<boolean> => {
      for (const selector of selectors) {
        const remaining = remainingMs();
        if (remaining === 0) {
          throw new TimeoutError(timeoutMessage);
        }
        const queryPromise = frame.$$(selector);
        let handles: Array<ElementHandle<Element>>;
        try {
          handles = await withTimeout(queryPromise, {
            timeout: remaining,
            message: timeoutMessage,
          });
        } catch (error) {
          void queryPromise.then(
            lateHandles =>
              Promise.allSettled(lateHandles.map(handle => handle.dispose())),
            () => {},
          );
          throw error;
        }
        try {
          if (!visible) {
            if (handles.length > 0) {
              return true;
            }
          } else {
            for (const handle of handles) {
              const visRemaining = remainingMs();
              if (visRemaining === 0) {
                throw new TimeoutError(timeoutMessage);
              }
              if (
                await withTimeout(handle.isVisible(), {
                  timeout: visRemaining,
                  message: timeoutMessage,
                })
              ) {
                return true;
              }
            }
          }
        } finally {
          void Promise.allSettled(handles.map(handle => handle.dispose()));
        }
      }
      return false;
    };

    while (true) {
      if (this.pptrPage.isClosed()) {
        throw new Error('Target closed');
      }

      let stillPresent = false;
      for (const frame of this.pptrPage.frames()) {
        if (frame.detached) {
          continue;
        }
        try {
          if (await isMatchingInFrame(frame)) {
            stillPresent = true;
            break;
          }
        } catch (error) {
          if (error instanceof TimeoutError || this.pptrPage.isClosed()) {
            throw error;
          }
          if (frame.detached) {
            continue;
          }
          if (
            error instanceof Error &&
            /Execution context was destroyed|Cannot find context with specified id|Cannot find default execution context|Frame was detached|Navigating frame was detached/i.test(
              error.message,
            )
          ) {
            logger?.(
              'Transient error while waiting for text to disappear',
              error,
            );
            stillPresent = true;
            break;
          }
          throw error;
        }
      }

      if (this.pptrPage.isClosed()) {
        throw new Error('Target closed');
      }

      if (!stillPresent) {
        return;
      }

      const remaining = remainingMs();
      if (remaining === 0) {
        throw new TimeoutError(timeoutMessage);
      }

      await new Promise(resolve =>
        setTimeout(resolve, Math.min(pollIntervalMs, remaining)),
      );
    }
  }

  lighthouseNavigation(flags?: Flags): Promise<RunnerResult | undefined> {
    return lighthouseNavigation(this.pptrPage, this.pptrPage.url(), {
      flags,
    });
  }

  lighthouseSnapshot(flags?: Flags): Promise<RunnerResult | undefined> {
    return lighthouseSnapshot(this.pptrPage, {
      flags,
    });
  }

  async getMemoryMetrics(
    options: {collectGarbage?: boolean} = {},
  ): Promise<MemoryMetrics> {
    if (options.collectGarbage) {
      const client = await this.pptrPage.createCDPSession();
      try {
        await client.send('HeapProfiler.collectGarbage');
      } finally {
        await client.detach().catch(() => {
          // Ignore detach errors if page closed.
        });
      }
    }
    const metrics = await this.pptrPage.metrics();
    const memoryMetrics: MemoryMetrics = {};
    if (metrics.JSHeapUsedSize !== undefined) {
      memoryMetrics.JSHeapUsedSize = metrics.JSHeapUsedSize;
    }
    if (metrics.JSHeapTotalSize !== undefined) {
      memoryMetrics.JSHeapTotalSize = metrics.JSHeapTotalSize;
    }
    if (metrics.Nodes !== undefined) {
      memoryMetrics.Nodes = metrics.Nodes;
    }
    if (metrics.JSEventListeners !== undefined) {
      memoryMetrics.JSEventListeners = metrics.JSEventListeners;
    }
    if (metrics.Documents !== undefined) {
      memoryMetrics.Documents = metrics.Documents;
    }
    if (metrics.Frames !== undefined) {
      memoryMetrics.Frames = metrics.Frames;
    }
    return memoryMetrics;
  }

  /**
   * We need to ignore favicon request as they make our test flaky
   */
  async setUpNetworkCollectorForTesting(): Promise<void> {
    this.networkCollector.dispose();
    this.networkCollector = new NetworkCollector(
      this.pptrPage,
      {maxNavigationSaved: this.#config.resolved.maxNavigationSaved},
      collect => {
        return {
          request: req => {
            if (req.url().includes('favicon.ico')) {
              return;
            }
            collect(req);
          },
        } as ListenerMap;
      },
    );
  }
}
