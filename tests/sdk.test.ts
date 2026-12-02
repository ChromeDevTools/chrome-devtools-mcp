/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import sinon from 'sinon';

import type {ServerConfig} from '../src/config/ServerConfig.js';
import {McpServer} from '../src/index.js';
import {attachDevTools, findUid, type SnapshotNode} from '../src/sdk/index.js';

describe('chrome-devtools-mcp/sdk', () => {
  describe('package exports', () => {
    it('resolves chrome-devtools-mcp/sdk and preserves root exports', async () => {
      const sdkMod = await import('chrome-devtools-mcp/sdk');
      const rootMod = await import('chrome-devtools-mcp');

      assert.strictEqual(typeof sdkMod.attachDevTools, 'function');
      assert.strictEqual(typeof sdkMod.findUid, 'function');
      assert.strictEqual(typeof rootMod.McpServer, 'function');
      assert.strictEqual(typeof rootMod.createMcpServer, 'function');
    });
  });

  describe('findUid', () => {
    const tree: SnapshotNode = {
      id: '1_0',
      role: 'RootWebArea',
      name: 'Shop',
      children: [
        {
          id: '1_1',
          role: 'textbox',
          name: 'Promo code',
        },
        {
          id: '1_2',
          role: 'button',
          name: 'Add Trail Runner',
        },
        {
          id: '1_3',
          role: 'button',
          name: 'Place order',
        },
      ],
    };

    it('matches by string substring, RegExp, role+name object, and predicate', () => {
      assert.strictEqual(findUid(tree, 'Trail Runner'), '1_2');
      assert.strictEqual(findUid({snapshot: tree, text: ''}, /^Place/), '1_3');
      assert.strictEqual(
        findUid(tree, {role: 'textbox', name: 'Promo'}),
        '1_1',
      );
      assert.strictEqual(
        findUid(tree, {role: 'button', name: /order$/}),
        '1_3',
      );
      assert.strictEqual(
        findUid(tree, node => node.role === 'button' && node.id === '1_2'),
        '1_2',
      );
    });

    it('returns null when no node matches or input is empty', () => {
      assert.strictEqual(findUid(tree, 'Missing'), null);
      assert.strictEqual(findUid(tree, {role: 'link', name: 'Place'}), null);
      assert.strictEqual(findUid(null, 'Shop'), null);
      assert.strictEqual(findUid(undefined, 'Shop'), null);
    });
  });

  describe('attachDevTools', () => {
    it('enables structuredContent, disables usageStatistics, and avoids roots warnings', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      mockServer.callTool.resolves({
        content: [
          {type: 'text', text: '## Network requests\nNo requests found.'},
        ],
        structuredContent: {networkRequests: []},
      });
      const fromStub = sinon.stub(McpServer, 'from').resolves(mockServer);
      const warnStub = sinon.stub(console, 'warn');

      const cd4a = await attachDevTools({pageIdRouting: false});
      const res = await cd4a.list_network_requests();
      await cd4a.close();

      sinon.assert.calledOnce(fromStub);
      const configArg: ServerConfig = fromStub.firstCall.args[0];
      assert.strictEqual(
        configArg.resolved.experimentalStructuredContent,
        true,
      );
      assert.strictEqual(configArg.resolved.usageStatistics, false);
      assert.strictEqual(configArg.resolved.allowUnrestrictedPaths, true);
      sinon.assert.notCalled(warnStub);
      assert.deepStrictEqual(res.networkRequests, []);
      assert.strictEqual(res.text, '## Network requests\nNo requests found.');
      sinon.assert.calledOnceWithExactly(
        mockServer.callTool,
        'list_network_requests',
        {},
      );
      sinon.assert.calledOnce(mockServer.close);
    });

    it('respects explicit filesystemRoot without conflicting with allowUnrestrictedPaths', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      const fromStub = sinon.stub(McpServer, 'from').resolves(mockServer);

      const cd4a = await attachDevTools({filesystemRoot: ['/tmp/sdk-test']});
      await cd4a.close();

      sinon.assert.calledOnce(fromStub);
      const configArg: ServerConfig = fromStub.firstCall.args[0];
      assert.deepStrictEqual(configArg.resolved.filesystemRoot, [
        '/tmp/sdk-test',
      ]);
      assert.strictEqual(configArg.resolved.allowUnrestrictedPaths, false);
    });

    it('throws an Error when a tool returns isError', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      mockServer.callTool.resolves({
        isError: true,
        content: [{type: 'text', text: 'Page not found'}],
      });
      sinon.stub(McpServer, 'from').resolves(mockServer);

      const cd4a = await attachDevTools({pageIdRouting: false});
      await assert.rejects(
        () => cd4a.take_snapshot(),
        /take_snapshot failed: Page not found/,
      );
      await cd4a.close();
    });

    it('auto-selects the active page when attaching via browserUrl and supplies pageId', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      mockServer.callTool.withArgs('list_pages', {}).resolves({
        content: [{type: 'text', text: '## Pages'}],
        structuredContent: {
          pages: [
            {id: 1, url: 'about:blank', title: '', selected: true},
            {
              id: 2,
              url: 'https://example.com',
              title: 'Example',
              selected: false,
            },
          ],
        },
      });
      mockServer.callTool.withArgs('select_page', {pageId: 2}).resolves({
        content: [{type: 'text', text: '## Pages'}],
        structuredContent: {
          pages: [
            {id: 1, url: 'about:blank', title: '', selected: false},
            {
              id: 2,
              url: 'https://example.com',
              title: 'Example',
              selected: true,
            },
          ],
        },
      });
      mockServer.callTool
        .withArgs('list_network_requests', {pageId: 2})
        .resolves({
          content: [{type: 'text', text: '## Network requests'}],
          structuredContent: {networkRequests: []},
        });
      mockServer.callTool
        .withArgs('list_network_requests', {pageId: 99})
        .resolves({
          content: [{type: 'text', text: '## Network requests'}],
          structuredContent: {networkRequests: []},
        });
      sinon.stub(McpServer, 'from').resolves(mockServer);

      const cd4a = await attachDevTools({
        browserUrl: 'http://127.0.0.1:9222',
      });

      sinon.assert.calledWithExactly(
        mockServer.callTool.firstCall,
        'list_pages',
        {},
      );
      sinon.assert.calledWithExactly(
        mockServer.callTool.secondCall,
        'select_page',
        {pageId: 2},
      );

      const defaultRes = await cd4a.list_network_requests();
      assert.deepStrictEqual(defaultRes.networkRequests, []);
      sinon.assert.calledWithExactly(
        mockServer.callTool.thirdCall,
        'list_network_requests',
        {pageId: 2},
      );

      await cd4a.list_network_requests({pageId: 99});
      sinon.assert.calledWithExactly(
        mockServer.callTool.getCall(3),
        'list_network_requests',
        {pageId: 99},
      );

      await cd4a.close();
    });

    it('skips auto-arming when autoSelectPage is false', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      sinon.stub(McpServer, 'from').resolves(mockServer);

      const cd4a = await attachDevTools({
        browserUrl: 'http://127.0.0.1:9222',
        autoSelectPage: false,
      });

      sinon.assert.notCalled(mockServer.callTool);
      await cd4a.close();
    });

    it('closes the server if auto-arming fails during attachDevTools', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      mockServer.callTool.resolves({
        isError: true,
        content: [{type: 'text', text: 'Could not connect to Chrome.'}],
      });
      sinon.stub(McpServer, 'from').resolves(mockServer);

      await assert.rejects(
        () => attachDevTools({browserUrl: 'http://127.0.0.1:9222'}),
        /list_pages failed: Could not connect to Chrome\./,
      );
      sinon.assert.calledOnce(mockServer.close);
    });

    it('supports Symbol.asyncDispose', async () => {
      const mockServer = sinon.createStubInstance(McpServer);
      mockServer.close.resolves();
      sinon.stub(McpServer, 'from').resolves(mockServer);

      {
        await using cd4a = await attachDevTools({pageIdRouting: false});
        assert.ok(cd4a);
      }

      sinon.assert.calledOnce(mockServer.close);
    });
  });
});
