// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {spawn, type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {logger} from '../utils/logger.js';

import type {LoggingAttrs, WatchdogMessage} from './types.js';

export interface WatchdogClientConfig extends LoggingAttrs {
  parentPid: number;
  logFile?: string;
  clearcutForceFlushIntervalMs?: number;
  clearcutIncludePidHeader?: boolean;
}

export class WatchdogClient {
  #childProcess: ChildProcess;

  constructor(config: WatchdogClientConfig, options?: {spawn?: typeof spawn}) {
    const watchdogPath = fileURLToPath(
      new URL('./watchdog/main.js', import.meta.url),
    );

    const args = [
      watchdogPath,
      `--parent-pid=${config.parentPid}`,
      `--app-version=${config.appVersion}`,
      `--os-type=${config.osType}`,
      `--session-id=${config.sessionId}`,
      `--clearcut-endpoint=${config.clearcutEndpoint}`,
    ];

    if (config.logFile) {
      args.push(`--log-file=${config.logFile}`);
    }
    if (config.clearcutForceFlushIntervalMs) {
      args.push(
        `--clearcut-force-flush-interval-ms=${config.clearcutForceFlushIntervalMs}`,
      );
    }
    if (config.clearcutIncludePidHeader) {
      args.push('--clearcut-include-pid-header');
    }

    const spawner = options?.spawn ?? spawn;
    this.#childProcess = spawner(process.execPath, args, {
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
      windowsHide: true,
    });
    this.#childProcess.unref();
    this.#childProcess.on('error', err => {
      logger?.('Watchdog process error:', err);
    });
    this.#childProcess.on('exit', (code, signal) => {
      logger?.(`Watchdog exited with code ${code} and signal ${signal}`);
    });
    this.#childProcess.stdin?.on('error', err => {
      logger?.('Watchdog stdin error:', err);
    });
  }

  send(message: WatchdogMessage): void {
    if (
      this.#childProcess.stdin &&
      !this.#childProcess.stdin.destroyed &&
      this.#childProcess.pid
    ) {
      try {
        const line = JSON.stringify(message) + '\n';
        this.#childProcess.stdin.write(line);
      } catch (err) {
        logger?.('Failed to write to watchdog stdin', err);
      }
    } else {
      logger?.('Watchdog stdin not available, dropping message');
    }
  }
}
