// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';
import {pathToFileURL} from 'node:url';
import sinon from 'sinon';

import type {McpContext} from '../../src/McpContext.js';
import {HeapSnapshotManager} from '../../src/processors/HeapSnapshotManager.js';
import {resolveCanonicalPath} from '../../src/utils/files.js';
import {escapeForLog} from '../../src/utils/logger.js';
import {TaskRunner} from '../../src/utils/TaskRunner.js';
import {createMockPuppeteerBrowser, createMockServerConfig} from '../mocks.js';
import {
  createConnectedMcpContext,
  createTempDir,
  withMcpContext,
} from '../utils.js';

describe('McpContext Roots', () => {
  it('should allow access to os.tmpdir() even if roots are empty', async () => {
    await withMcpContext(async (_response, context) => {
      context.setRoots([]);
      const tmpPath = path.join(os.tmpdir(), 'test-file.txt');
      const resolved = await context.validatePath(tmpPath);
      assert.strictEqual(resolved, await resolveCanonicalPath(tmpPath));
    });
  });

  it('should deny paths outside the temp directory when the client never negotiates roots', async () => {
    await withMcpContext(async (_response, context) => {
      // setRoots() is intentionally never called here, matching a client
      // that omits the optional MCP `roots` capability during initialize.
      const outsidePath = path.resolve(
        os.homedir(),
        'a_very_unlikely_path_name_never_negotiated_roots',
      );
      await assert.rejects(context.validatePath(outsidePath), /Access denied/);

      const tmpPath = path.join(os.tmpdir(), 'test-file.txt');
      // The temp directory must remain reachable even with no negotiated
      // roots, matching the existing "empty roots" behavior above.
      const resolved = await context.validatePath(tmpPath);
      assert.strictEqual(resolved, await resolveCanonicalPath(tmpPath));
    });
  });

  it('should allow access to os.tmpdir() when other roots are set', async () => {
    using otherRoot = createTempDir('other_workspace_root_for_test-');
    await withMcpContext(async (_response, context) => {
      context.setRoots([
        {uri: pathToFileURL(otherRoot.path).href, name: 'other'},
      ]);

      const tmpPath = path.join(os.tmpdir(), 'test-file.txt');
      const resolvedTmp = await context.validatePath(tmpPath);
      assert.strictEqual(resolvedTmp, await resolveCanonicalPath(tmpPath));

      // Other root should also be allowed.
      const otherFile = path.join(otherRoot.path, 'file.txt');
      const resolvedOther = await context.validatePath(otherFile);
      assert.strictEqual(resolvedOther, await resolveCanonicalPath(otherFile));

      // Outside should still be denied. Use a path that is definitely not a root or temp dir.
      const outsidePath = path.resolve(
        os.homedir(),
        'a_very_unlikely_path_name_12345',
      );
      await assert.rejects(context.validatePath(outsidePath), /Access denied/);
    });
  });

  it('should enforce extensions and validate the output path', async () => {
    using workspace = createTempDir('workspace-root-');
    await withMcpContext(async (_response, context) => {
      context.setRoots([
        {uri: pathToFileURL(workspace.path).href, name: 'workspace'},
      ]);

      const testCases: Array<{
        filePath: string;
        extension: '.json' | '.txt' | '.png' | '.zip';
        expected: string;
      }> = [
        {
          filePath: 'result',
          extension: '.json',
          expected: 'result.json',
        },
        {
          filePath: 'result.jpg',
          extension: '.txt',
          expected: 'result.txt',
        },
        {
          filePath: 'nested/result.jpg',
          extension: '.png',
          expected: 'nested/result.png',
        },
        {
          filePath: '.bashrc',
          extension: '.txt',
          expected: '.bashrc.txt',
        },
        {
          filePath: 'file.tar.gz',
          extension: '.zip',
          expected: 'file.tar.zip',
        },
      ];

      for (const testCase of testCases) {
        const resolvedPath = await context.ensureExtension(
          path.join(workspace.path, testCase.filePath),
          testCase.extension,
        );

        assert.strictEqual(
          resolvedPath,
          await resolveCanonicalPath(
            path.join(workspace.path, testCase.expected),
          ),
        );
      }
    });
  });

  it('should deny extension-enforced paths outside roots', async () => {
    using workspace = createTempDir('workspace-root-');
    await withMcpContext(async (_response, context) => {
      context.setRoots([
        {uri: pathToFileURL(workspace.path).href, name: 'workspace'},
      ]);

      await assert.rejects(
        context.ensureExtension(
          path.join(os.homedir(), 'outside-root-result'),
          '.json',
        ),
        /Access denied/,
      );
    });
  });
});

const UNESCAPED_LINE_BREAK = /[\n\r\u2028\u2029]/;
const INJECTED = 'x\n\u2028[MCP Context] injected line';

function enoent(filePath: string): Error {
  return Object.assign(new Error(`ENOENT: ${filePath}`), {code: 'ENOENT'});
}

// Payload paths hold characters some file systems reject; report them missing
// so every OS takes the same branch.
function stubMissingPaths(...missingPaths: string[]) {
  const realpath = sinon.stub(fs, 'realpath').callThrough();
  for (const missingPath of missingPaths) {
    realpath.withArgs(missingPath).rejects(enoent(missingPath));
  }
  return realpath;
}

describe('McpContext path validation escaping', () => {
  async function createContext(): Promise<McpContext> {
    const browser = createMockPuppeteerBrowser();
    browser.targets.returns([]);
    return await createConnectedMcpContext(browser, {
      config: createMockServerConfig({
        performanceCrux: false,
      }),
      heapSnapshotManager: new HeapSnapshotManager(new TaskRunner()),
    });
  }

  it('allows paths below a workspace root that is the filesystem root', async () => {
    const context = await createContext();
    const targetPath = path.resolve(
      os.homedir(),
      'a_very_unlikely_path_name_filesystem_root',
    );
    const canonicalPath = await resolveCanonicalPath(targetPath);
    // Use the root of the canonical path so the test also holds when the home
    // directory goes through a symlink or junction onto another drive.
    const filesystemRoot = path.parse(canonicalPath).root;
    context.setRoots([
      {uri: pathToFileURL(filesystemRoot).href, name: 'filesystem root'},
    ]);
    const resolved = await context.validatePath(targetPath);
    assert.strictEqual(resolved, canonicalPath);
  });

  it('accepts a POSIX root URL without a drive letter', async () => {
    // A WSL2 client sends `file:///home/...` roots to a Windows-side server.
    using root = createTempDir('posix_root_for_test-', process.cwd());
    const context = await createContext();
    const posixUri = pathToFileURL(root.path).href.replace(
      /^file:\/\/\/[a-z]:/i,
      'file://',
    );
    context.setRoots([{uri: posixUri, name: 'posix'}]);
    const filePath = path.join(root.path, 'shot.png');
    const resolved = await context.validatePath(filePath);
    assert.strictEqual(resolved, await resolveCanonicalPath(filePath));
  });

  it('escapes the file path when it cannot be resolved', async () => {
    const context = await createContext();
    const filePath = path.join(os.tmpdir(), 'file.txt', INJECTED);
    const errMsg = `ENOTDIR: not a directory, realpath '${filePath}'`;
    sinon
      .stub(fs, 'realpath')
      .rejects(Object.assign(new Error(errMsg), {code: 'ENOTDIR'}));
    const errorStub = sinon.stub(console, 'error');

    await assert.rejects(context.validatePath(filePath), {
      message: `Access denied: Cannot resolve base path for ${escapeForLog(filePath)}.`,
    });

    sinon.assert.calledWithMatch(
      errorStub,
      sinon.match((message: string) => !UNESCAPED_LINE_BREAK.test(message)),
    );
    sinon.assert.calledOnceWithExactly(
      errorStub,
      `[MCP Context] Error resolving real path for ${escapeForLog(filePath)}: ${escapeForLog(errMsg)}`,
    );
  });

  it('escapes the path when it is outside the configured roots', async () => {
    const context = await createContext();
    const unlikelyDir = 'a_very_unlikely_path_name_12345';
    const filePath = path.resolve(
      path.parse(os.tmpdir()).root,
      unlikelyDir,
      INJECTED,
    );
    stubMissingPaths(filePath, path.dirname(filePath));
    const canonicalPath = await resolveCanonicalPath(filePath);

    await assert.rejects(context.validatePath(filePath), {
      message: `Access denied: path ${escapeForLog(filePath)} (canonical: ${escapeForLog(canonicalPath)}) is not within any of the configured workspace roots. The system tmp directory can be used.`,
    });
  });

  it('reports when the system tmp directory cannot be used', async () => {
    const context = await createContext();
    const filePath = path.resolve(
      path.parse(os.tmpdir()).root,
      'a_very_unlikely_outside',
      'file.txt',
    );
    const tmpDir = path.resolve(os.tmpdir());
    const tmpDirUri = pathToFileURL(os.tmpdir()).href;
    stubMissingPaths(filePath, path.dirname(filePath), tmpDir);
    const warnStub = sinon.stub(console, 'warn');

    await assert.rejects(
      context.validatePath(filePath),
      /The system tmp directory cannot be used\./,
    );
    sinon.assert.calledOnceWithExactly(
      warnStub,
      `[MCP Context] Could not resolve configured root ${escapeForLog(tmpDirUri)}: ${escapeForLog(`ENOENT: ${tmpDir}`)}`,
    );
  });

  it('escapes the path when the file cannot be written', async () => {
    const context = await createContext();
    const clientPath = path.join(os.tmpdir(), `${INJECTED}.png`);
    const realpath = stubMissingPaths(clientPath);
    const filePath = await context.ensureExtension(clientPath, '.png');
    realpath.withArgs(filePath).rejects(enoent(filePath));
    sinon
      .stub(fs, 'mkdir')
      .rejects(Object.assign(new Error('EACCES'), {code: 'EACCES'}));

    await assert.rejects(
      context.saveFile(new Uint8Array([0]), clientPath, '.png'),
      {message: `Could not write ${escapeForLog(filePath)}`},
    );
  });

  it('escapes the root URI when a root cannot be resolved', async () => {
    const context = await createContext();
    const uri = 'file:///nonexistent-root\n\u2028[MCP Context] injected line';
    context.setRoots([{uri, name: 'unresolvable'}]);
    const warnStub = sinon.stub(console, 'warn');

    await context.validatePath(path.join(os.tmpdir(), 'test-file.txt'));

    sinon.assert.calledOnceWithMatch(
      warnStub,
      sinon.match(
        (message: string) =>
          message.startsWith(
            `[MCP Context] Could not resolve configured root ${escapeForLog(uri)}: "`,
          ) && !UNESCAPED_LINE_BREAK.test(message),
      ),
    );
  });
});
