// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import util from 'node:util';

import type {Logger} from '../types.js';

const mcpDebugNamespace = 'mcp:log';

let logFileStream: fs.WriteStream | undefined;

const debugLog = util.debuglog(mcpDebugNamespace);

export function saveLogsToFile(fileName: string): fs.WriteStream {
  const logFile = fs.createWriteStream(fileName, {flags: 'a+'});
  logFile.on('error', function (error) {
    console.error(`Error when opening/writing to log file: ${error.message}`);
    logFile.end();
    process.exit(1);
  });
  logFileStream = logFile;
  return logFile;
}

export function flushLogs(
  logFile: fs.WriteStream,
  timeoutMs = 2000,
): Promise<void> {
  if (logFileStream === logFile) {
    logFileStream = undefined;
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(reject, timeoutMs);
    logFile.end(() => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

/**
 * Removes terminal control sequences from untrusted text before it reaches a
 * TTY. Strips CSI sequences (ESC [ ... final-byte), OSC sequences (ESC ] ...
 * terminated by BEL or ST, with payloads), and any remaining C0/C1 controls
 * except \n. An unterminated OSC affects only its own line. Used for output
 * lines that interpolate tool-response text, which may contain
 * page-controlled strings.
 */
export function stripTerminalEscapes(value: string): string {
  return value
    .replace(/\x1b\[[\x30-\x3f\x20-\x2f]*[\x40-\x7e]/g, '')
    .replace(/\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\)/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
}

/**
 * Encodes a value for interpolation into a one-line log or error message. The
 * result is a JSON string literal that also escapes DEL, C1 controls and
 * U+2028/U+2029, which JSON.stringify leaves raw but terminals and line
 * readers act on.
 */
export function escapeForLog(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Redact credentials from URLs used in connection and diagnostic logs.
 * The URL passed to Puppeteer is never modified.
 */
export function redactUrlForLogging(value: string): string {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    if (url.search) {
      url.search = '?REDACTED';
    }
    return url.toString();
  } catch {
    // Unparseable URLs might still contain credentials. Fail closed.
    return '[REDACTED]';
  }
}

function redactHeadersForLogging(
  headers: Record<string, unknown>,
): Record<string, string> {
  return Object.fromEntries(
    Object.keys(headers).map(name => [name, '[REDACTED]']),
  );
}

/**
 * Return a redacted copy of the Puppeteer connection options for logging.
 * Keep the actual headers and connection URLs intact for Puppeteer.
 */
export function redactConnectOptionsForLogging<
  T extends {
    headers?: Record<string, string>;
    wsOptions?: {
      headers?: Record<string, unknown>;
    };
    browserWSEndpoint?: string;
    browserURL?: string;
  },
>(options: T): T {
  return {
    ...options,
    ...(options.headers
      ? {headers: redactHeadersForLogging(options.headers)}
      : {}),
    ...(options.wsOptions?.headers
      ? {
          wsOptions: {
            ...options.wsOptions,
            headers: redactHeadersForLogging(options.wsOptions.headers),
          },
        }
      : {}),
    ...(options.browserWSEndpoint
      ? {browserWSEndpoint: redactUrlForLogging(options.browserWSEndpoint)}
      : {}),
    ...(options.browserURL
      ? {browserURL: redactUrlForLogging(options.browserURL)}
      : {}),
  };
}

/**
 * Filter sensitive CLI arguments in the daemon startup log only.
 * Spawn still receives the original arguments unchanged.
 */
export function redactDaemonArgsForLogging(args: readonly string[]): string[] {
  const headersFlag = /^--ws-?headers$/i;
  const endpointFlag = /^--(?:ws-?endpoint|browser-?url)$/i;
  return args.map((arg, index) => {
    const previous = args[index - 1] ?? '';
    if (headersFlag.test(previous)) {
      return '[REDACTED]';
    }
    if (endpointFlag.test(previous)) {
      return redactUrlForLogging(arg);
    }
    const equalsAt = arg.indexOf('=');
    if (equalsAt === -1) {
      return arg;
    }
    const flag = arg.slice(0, equalsAt);
    const value = arg.slice(equalsAt + 1);
    if (headersFlag.test(flag)) {
      return `${flag}=[REDACTED]`;
    }
    if (endpointFlag.test(flag)) {
      return `${flag}=${redactUrlForLogging(value)}`;
    }
    return arg;
  });
}

export const logger: Logger = (...args: unknown[]) => {
  if (logFileStream) {
    logFileStream.write(
      `${new Date().toISOString()} ${mcpDebugNamespace} ${util.format(...args)}\n`,
    );
  } else if (debugLog.enabled) {
    debugLog('%s %s', new Date().toISOString(), util.format(...args));
  }
};

export const puppeteerLogger = (prefix: string): Logger | undefined => {
  const dbg = util.debuglog(prefix);

  if (!dbg.enabled) {
    return;
  }

  const stream = logFileStream;
  if (stream) {
    return (...args: unknown[]): void => {
      stream.write(
        `${new Date().toISOString()} ${prefix} ${util.format(...args)}\n`,
      );
    };
  }

  return (...args: unknown[]): void => {
    dbg('%s %s', new Date().toISOString(), util.format(...args));
  };
};
