// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_FILE_NAME = 'cd4a.config.json';

/**
 * Turns off config file discovery, for example in tests. A config file passed
 * via `--config` is still used.
 */
export const NO_CONFIG_DISCOVERY_ENV =
  'CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY';

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath, {throwIfNoEntry: false})?.isFile() ?? false;
  } catch {
    return false;
  }
}

/**
 * Finds the config file in the predefined locations. The first existing file
 * wins, config files are not merged.
 *
 * Locations, from highest to lowest priority:
 * 1. `${PLUGIN_DATA}/cd4a.config.json`
 * 2. The global config: `$XDG_CONFIG_HOME/cd4a/config.json` on macOS and
 *    Linux, `%LOCALAPPDATA%/Google/cd4a/config.json` on Windows, with a
 *    fallback to `~/.config/cd4a/config.json`.
 *
 * An explicit `--config` takes precedence over all of them and is handled by
 * the ConfigParser. Discovery is turned off if the
 * `CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY` env variable is set.
 */
export class ConfigLocator {
  getSearchPaths(env: NodeJS.ProcessEnv = process.env): string[] {
    const searchPaths: string[] = [];
    const pluginData = env['PLUGIN_DATA'];
    if (pluginData) {
      searchPaths.push(path.join(pluginData, CONFIG_FILE_NAME));
    }
    searchPaths.push(this.getGlobalConfigPath(env));
    return searchPaths;
  }

  getGlobalConfigPath(
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
    homedir: string = os.homedir(),
  ): string {
    if (platform === 'win32') {
      const localAppData = env['LOCALAPPDATA'];
      if (localAppData) {
        return path.join(localAppData, 'Google', 'cd4a', 'config.json');
      }
    } else {
      // Per the XDG Base Directory spec, relative paths must be ignored.
      const xdgConfigHome = env['XDG_CONFIG_HOME'];
      if (xdgConfigHome && path.isAbsolute(xdgConfigHome)) {
        return path.join(xdgConfigHome, 'cd4a', 'config.json');
      }
    }
    return path.join(homedir, '.config', 'cd4a', 'config.json');
  }

  locate(
    env: NodeJS.ProcessEnv = process.env,
    checkIsFile: (filePath: string) => boolean = isFile,
  ): string | undefined {
    if (env[NO_CONFIG_DISCOVERY_ENV]) {
      return undefined;
    }
    return this.getSearchPaths(env).find(filePath => checkIsFile(filePath));
  }
}
