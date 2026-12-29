// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {UncaughtError} from '../collectors/PageCollector.js';
import {
  createStackTraceForConsoleMessage,
  type FormattableAsyncFragment,
  type FormattableFragment,
  type FormattableFrame,
  type FormattableStackTrace,
  type SessionLike,
  type TargetUniverse,
  SymbolizedError,
} from '../devtools/DevtoolsUtils.js';
import * as DevTools from '../third_party/browser.js';
import type {ConsoleMessage, Protocol} from '../third_party/browser.js';

import type {IssueFormatter} from './IssueFormatter.js';
import {formatRemoteObject} from './RemoteObjectFormatter.js';

export interface ConsoleFormatterOptions {
  fetchDetailedData?: boolean;
  // Fetches the stack trace and includes it in the concise output.
  fetchStackTrace?: boolean;
  // Fetches the stack trace and includes only the top frame in concise output.
  includeTopStackFrame?: boolean;
  id: number;
  devTools?: TargetUniverse;
  resolvedArgsForTesting?: unknown[];
  resolvedStackTraceForTesting?: FormattableStackTrace;
  resolvedCauseForTesting?: SymbolizedError;
  isIgnoredForTesting?: IgnoreCheck;
}

export type IgnoreCheck = (frame: FormattableFrame) => boolean;

interface ConsoleMessageConcise {
  type: string;
  text: string;
  argsCount: number;
  id: number;
  count?: number;
  // pre-formatted stacktrace.
  stackTrace?: string;
}

interface ConsoleMessageDetailed extends ConsoleMessageConcise {
  // pre-formatted args.
  args: string[];
  // pre-formatted stacktrace.
  stackTrace?: string;
}

function isSession(value: unknown): value is SessionLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'send' in value &&
    typeof value.send === 'function'
  );
}

// JSON.stringify prints Map, Set, functions and DOM nodes as `{}`, and throws
// on symbols and cyclic objects. Those are formatted from their preview.
function isJsonLike(remoteObject: Protocol.Runtime.RemoteObject): boolean {
  if (remoteObject.type === 'object') {
    return (
      remoteObject.subtype === undefined ||
      remoteObject.subtype === 'array' ||
      remoteObject.subtype === 'null'
    );
  }
  return (
    remoteObject.type !== 'function' &&
    remoteObject.type !== 'symbol' &&
    remoteObject.type !== 'bigint'
  );
}

// An object other than an error or null has an identity, so like DevTools,
// a message that logs one is never grouped.
function areArgsEqual(
  a: Protocol.Runtime.RemoteObject[],
  b: Protocol.Runtime.RemoteObject[],
): boolean {
  return (
    a.length === b.length &&
    a.every((arg, i) => {
      if (
        arg.type === 'object' &&
        arg.subtype !== 'error' &&
        arg.subtype !== 'null'
      ) {
        return false;
      }
      const other = b[i];
      return (
        arg.type === other.type &&
        arg.subtype === other.subtype &&
        arg.value === other.value &&
        arg.unserializableValue === other.unserializableValue &&
        arg.description === other.description
      );
    })
  );
}

export class ConsoleFormatter {
  readonly #id: number;
  readonly #type: string;
  readonly #text: string;

  readonly #argCount: number;
  readonly #resolvedArgs: unknown[];
  readonly #args: Protocol.Runtime.RemoteObject[];

  readonly #stack?: FormattableStackTrace;
  readonly #cause?: SymbolizedError;
  readonly #includeStackInConcise: boolean;
  readonly #includeTopStackFrame: boolean;

  readonly isIgnored: IgnoreCheck;

  protected constructor(params: {
    id: number;
    type: string;
    text: string;
    isIgnored: IgnoreCheck;
    argCount?: number;
    resolvedArgs?: unknown[];
    args?: Protocol.Runtime.RemoteObject[];
    stack?: FormattableStackTrace;
    cause?: SymbolizedError;
    includeStackInConcise?: boolean;
    includeTopStackFrame?: boolean;
  }) {
    this.#id = params.id;
    this.#type = params.type;
    this.#text = params.text;
    this.#argCount = params.argCount ?? 0;
    this.#resolvedArgs = params.resolvedArgs ?? [];
    this.#args = params.args ?? [];
    this.#stack = params.stack;
    this.#cause = params.cause;
    this.#includeStackInConcise = params.includeStackInConcise ?? false;
    this.#includeTopStackFrame = params.includeTopStackFrame ?? false;
    this.isIgnored = params.isIgnored;
  }

  static async from(
    msg: ConsoleMessage | UncaughtError,
    options: ConsoleFormatterOptions,
  ): Promise<ConsoleFormatter> {
    const ignoreListManager = options?.devTools?.universe.context.get(
      DevTools.DevTools.IgnoreListManager,
    );
    const isIgnored: IgnoreCheck =
      options.isIgnoredForTesting ||
      (frame => {
        if (!ignoreListManager) {
          return false;
        }
        if (frame.uiSourceCode) {
          return ignoreListManager.isUserOrSourceMapIgnoreListedUISourceCode(
            frame.uiSourceCode,
          );
        }
        if (frame.url) {
          return ignoreListManager.isUserIgnoreListedURL(
            frame.url as Parameters<
              DevTools.DevTools.IgnoreListManager['isUserIgnoreListedURL']
            >[0],
          );
        }
        return false;
      });

    if (msg instanceof UncaughtError) {
      const error = await SymbolizedError.fromDetails({
        devTools: msg.fromOtherTarget ? undefined : options?.devTools,
        details: msg.details,
        targetId: msg.targetId,
        session: msg.session,
        includeStackAndCause:
          options.fetchDetailedData ||
          options.fetchStackTrace ||
          options.includeTopStackFrame,
        resolvedStackTraceForTesting: options?.resolvedStackTraceForTesting,
        resolvedCauseForTesting: options?.resolvedCauseForTesting,
      });
      return new ConsoleFormatter({
        id: options.id,
        type: 'error',
        text: error.message,
        stack: error.stackTrace,
        cause: error.cause,
        includeStackInConcise: options.fetchStackTrace,
        includeTopStackFrame: options.includeTopStackFrame,
        isIgnored,
      });
    }

    let resolvedArgs: unknown[] = [];
    if (options.resolvedArgsForTesting) {
      resolvedArgs = options.resolvedArgsForTesting;
    } else if (options.fetchDetailedData) {
      resolvedArgs = await Promise.all(
        msg.args().map(async (arg, i) => {
          try {
            const remoteObject = arg.remoteObject();
            if (
              remoteObject.type === 'object' &&
              remoteObject.subtype === 'error'
            ) {
              return await SymbolizedError.fromError({
                devTools: options.devTools,
                error: remoteObject,
                // @ts-expect-error Internal ConsoleMessage API
                targetId: msg._targetId(),
                // The objectId is only valid on the session of its handle.
                session:
                  'client' in arg && isSession(arg.client)
                    ? arg.client
                    : undefined,
              });
            }
            if (!isJsonLike(remoteObject)) {
              return formatRemoteObject(remoteObject);
            }
            try {
              return await arg.jsonValue();
            } catch (error) {
              // JSON can't represent the value (for example, a cyclic object)
              // or the page is gone; the preview still describes it.
              if (remoteObject.preview) {
                return formatRemoteObject(remoteObject);
              }
              throw error;
            }
          } catch {
            return `<error: Argument ${i} is no longer available>`;
          }
        }),
      );
    }

    let stack: FormattableStackTrace | undefined;
    if (options.resolvedStackTraceForTesting) {
      stack = options.resolvedStackTraceForTesting;
    } else if (
      (options.fetchDetailedData ||
        options.fetchStackTrace ||
        options.includeTopStackFrame) &&
      options.devTools
    ) {
      try {
        stack = await createStackTraceForConsoleMessage(options.devTools, msg);
      } catch {
        // ignore
      }
    }

    let text = msg.text();
    const locUrl = msg.location().url;
    if (
      locUrl &&
      text.startsWith('Failed to load resource') &&
      !text.includes(locUrl)
    ) {
      text = `${text} (${locUrl})`;
    }

    return new ConsoleFormatter({
      id: options.id,
      type: msg.type(),
      text,
      argCount: resolvedArgs.length || msg.args().length,
      resolvedArgs,
      args: msg.args().map(arg => arg.remoteObject()),
      stack,
      includeStackInConcise: options.fetchStackTrace,
      includeTopStackFrame: options.includeTopStackFrame,
      isIgnored,
    });
  }

  // The short format for a console message.
  toString(): string {
    return convertConsoleMessageConciseToString(this.toJSON());
  }

  // The verbose format for a console message, including all details.
  toStringDetailed(): string {
    return convertConsoleMessageConciseDetailedToString(this.toJSONDetailed());
  }

  #getText(): string {
    if (this.#text) {
      return this.#text;
    }
    if (this.#resolvedArgs.length > 0) {
      return formatArg(this.#resolvedArgs[0], this);
    }
    return '';
  }

  #getArgs(): unknown[] {
    if (this.#resolvedArgs.length > 0) {
      const args = [...this.#resolvedArgs];
      // If there is no text, the first argument serves as text (see formatMessage).
      if (!this.#text) {
        args.shift();
      }
      return args;
    }
    return [];
  }

  toJSON(): ConsoleMessageConcise {
    const json: ConsoleMessageConcise = {
      type: this.#type,
      text: this.#getText(),
      argsCount: this.#argCount,
      id: this.#id,
    };
    if (this.#includeStackInConcise && this.#stack) {
      json.stackTrace = formatStackTrace(this.#stack, this.#cause, this, {
        includeNote: false,
      });
    } else if (this.#includeTopStackFrame && this.#stack) {
      const fullStack = formatStackTrace(this.#stack, this.#cause, this, {
        includeNote: false,
      });
      const firstLine = fullStack
        .split('\n')
        .map(l => l.trim())
        .find(
          l => l.length > 0 && !l.startsWith('Note:') && !l.startsWith('---'),
        );
      if (firstLine) {
        json.stackTrace = firstLine;
      }
    }
    return json;
  }

  /**
   * Groups consecutive messages with the same type, text, and arguments.
   * Similar to Chrome DevTools' console grouping behavior.
   */
  static groupConsecutive(
    messages: Array<ConsoleFormatter | IssueFormatter>,
  ): Array<ConsoleFormatter | IssueFormatter> {
    const grouped: Array<{
      message: ConsoleFormatter | IssueFormatter;
      count: number;
    }> = [];
    for (const msg of messages) {
      const prev = grouped[grouped.length - 1];
      if (
        prev &&
        prev.message instanceof ConsoleFormatter &&
        msg instanceof ConsoleFormatter &&
        prev.message.#type === msg.#type &&
        prev.message.#getText() === msg.#getText() &&
        prev.message.#argCount === msg.#argCount &&
        areArgsEqual(prev.message.#args, msg.#args)
      ) {
        prev.count++;
      } else {
        grouped.push({message: msg, count: 1});
      }
    }
    return grouped.map(({message, count}) =>
      count > 1 && message instanceof ConsoleFormatter
        ? new GroupedConsoleFormatter(
            {
              id: message.#id,
              type: message.#type,
              text: message.#text,
              argCount: message.#argCount,
              stack: message.#stack,
              cause: message.#cause,
              includeStackInConcise: message.#includeStackInConcise,
              includeTopStackFrame: message.#includeTopStackFrame,
              isIgnored: message.isIgnored,
            },
            count,
          )
        : message,
    );
  }

  toJSONDetailed(): ConsoleMessageDetailed {
    return {
      id: this.#id,
      type: this.#type,
      text: this.#getText(),
      argsCount: this.#argCount,
      args: this.#getArgs().map(arg => formatArg(arg, this)),
      stackTrace: this.#stack
        ? formatStackTrace(this.#stack, this.#cause, this)
        : undefined,
    };
  }
}

export class GroupedConsoleFormatter extends ConsoleFormatter {
  readonly #count: number;

  constructor(
    params: {
      id: number;
      type: string;
      text: string;
      argCount: number;
      isIgnored: IgnoreCheck;
      stack?: FormattableStackTrace;
      cause?: SymbolizedError;
      includeStackInConcise?: boolean;
      includeTopStackFrame?: boolean;
    },
    count: number,
  ) {
    super(params);
    this.#count = count;
  }

  override toString(): string {
    return convertConsoleMessageConciseToString(this.toJSON());
  }

  override toJSON(): ConsoleMessageConcise {
    const json = super.toJSON();
    json.count = this.#count;
    return json;
  }
}

function convertConsoleMessageConciseToString(
  msg: ConsoleMessageConcise,
): string {
  const countSuffix = msg.count && msg.count > 1 ? ` [${msg.count} times]` : '';
  const messageLine = `msgid=${msg.id} [${msg.type}] ${msg.text} (${msg.argsCount} args)${countSuffix}`;
  if (!msg.stackTrace) {
    return messageLine;
  }
  const indentedStackTrace = msg.stackTrace
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n');
  return `${messageLine}\n${indentedStackTrace}`;
}

function convertConsoleMessageConciseDetailedToString(
  msg: ConsoleMessageDetailed,
): string {
  const result = [
    `ID: ${msg.id}`,
    `Message: ${msg.type}> ${msg.text}`,
    formatArgs(msg),
    ...(msg.stackTrace ? ['### Stack trace', msg.stackTrace] : []),
  ].filter(line => !!line);
  return result.join('\n');
}

function formatArgs(msg: ConsoleMessageDetailed): string {
  const args = msg.args;

  if (!args.length) {
    return '';
  }

  const result = ['### Arguments'];

  for (const [key, arg] of args.entries()) {
    result.push(`Arg #${key}: ${arg}`);
  }

  return result.join('\n');
}

function formatArg(arg: unknown, formatter: {isIgnored: IgnoreCheck}): string {
  if (arg instanceof SymbolizedError) {
    return [
      arg.message,
      arg.stackTrace
        ? formatStackTrace(arg.stackTrace, arg.cause, formatter)
        : undefined,
    ]
      .filter(line => !!line)
      .join('\n');
  }
  return typeof arg === 'object' ? JSON.stringify(arg) : String(arg);
}

const STACK_TRACE_MAX_LINES = 50;

function formatStackTrace(
  stackTrace: FormattableStackTrace,
  cause: SymbolizedError | undefined,
  formatter: {isIgnored: IgnoreCheck},
  options?: {includeNote?: boolean},
): string {
  const lines = formatStackTraceInner(stackTrace, cause, formatter);
  const includedLines = lines.slice(0, STACK_TRACE_MAX_LINES);
  const reminderCount = lines.length - includedLines.length;

  return [
    ...includedLines,
    reminderCount > 0 ? `... and ${reminderCount} more frames` : '',
    options?.includeNote === false
      ? ''
      : 'Note: line and column numbers use 1-based indexing',
  ]
    .filter(line => !!line)
    .join('\n');
}

function formatStackTraceInner(
  stackTrace: FormattableStackTrace | undefined,
  cause: SymbolizedError | undefined,
  formatter: {isIgnored: IgnoreCheck},
): string[] {
  if (!stackTrace) {
    return [];
  }

  return [
    ...formatFragment(stackTrace.syncFragment, formatter),
    ...stackTrace.asyncFragments
      .map(item => formatAsyncFragment(item, formatter))
      .flat(),
    ...formatCause(cause, formatter),
  ];
}

function formatFragment(
  fragment: FormattableFragment,
  formatter: {isIgnored: IgnoreCheck},
): string[] {
  const frames = fragment.frames.filter(frame => !formatter.isIgnored(frame));
  return frames.map(formatFrame);
}

function formatAsyncFragment(
  fragment: FormattableAsyncFragment,
  formatter: {isIgnored: IgnoreCheck},
): string[] {
  const formattedFrames = formatFragment(fragment, formatter);
  if (formattedFrames.length === 0) {
    return [];
  }

  const separatorLineLength = 40;
  const prefix = `--- ${fragment.description || 'async'} `;
  const separator =
    prefix + '-'.repeat(Math.max(0, separatorLineLength - prefix.length));
  return [separator, ...formattedFrames];
}

function formatFrame(frame: FormattableFrame): string {
  let result = `at ${frame.name ?? '<anonymous>'}`;
  if (frame.uiSourceCode) {
    const location = frame.uiSourceCode.uiLocation(frame.line, frame.column);
    result += ` (${location.linkText(/* skipTrim */ false, /* showColumnNumber */ true)})`;
  } else if (frame.url) {
    // Like linkText(), print the 0-based raw position 1-based, and a wasm
    // position as its hex byte offset.
    const position = frame.url.startsWith('wasm://')
      ? `0x${frame.column.toString(16)}`
      : `${frame.line + 1}:${frame.column + 1}`;
    result += ` (${frame.url}:${position})`;
  }
  return result;
}

function formatCause(
  cause: SymbolizedError | undefined,
  formatter: {isIgnored: IgnoreCheck},
): string[] {
  if (!cause) {
    return [];
  }

  return [
    `Caused by: ${cause.message}`,
    ...formatStackTraceInner(cause.stackTrace, cause.cause, formatter),
  ];
}
