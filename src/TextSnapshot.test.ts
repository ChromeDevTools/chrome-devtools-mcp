// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {afterEach, describe, it} from 'node:test';
import sinon from 'sinon';

import {
  createMockAXNode,
  createMockElementHandle,
  createMockMcpPage,
} from '../tests/mocks.js';

import {TextSnapshot} from './TextSnapshot.js';

describe('TextSnapshot', () => {
  afterEach(() => {
    TextSnapshot.resetCounter();
  });

  it('rejects when the accessibility tree does not arrive within the timeout', async () => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const page = createMockMcpPage();
    page.pptrPage.accessibility.snapshot.returns(new Promise(() => {}));

    const assertion = assert.rejects(
      TextSnapshot.create(page),
      /Timed out after 10000ms waiting for the accessibility tree/,
    );
    await clock.tickAsync(10_000);
    await assertion;
  });

  it('filters the full compact snapshot to the selected root and releases its handle', async () => {
    const page = createMockMcpPage();
    page.uniqueBackendNodeIdToMcpId = new Map();
    page.extraHandles = [];
    const {handle} = createMockElementHandle();
    handle.backendNodeId.resolves(1);
    page.pptrPage.$.resolves(handle);
    page.pptrPage.accessibility.snapshot.resolves(
      createMockAXNode('RootWebArea', {
        loaderId: '1',
        children: [
          createMockAXNode('navigation', {backendNodeId: 1, loaderId: '1'}),
        ],
      }),
    );

    const snapshot = await TextSnapshot.create(page, {selector: '#main-nav'});

    assert.strictEqual(snapshot.root.role, 'navigation');
    sinon.assert.calledOnceWithExactly(page.pptrPage.$, '#main-nav');
    sinon.assert.calledOnceWithExactly(page.pptrPage.accessibility.snapshot, {
      includeIframes: true,
      interestingOnly: true,
    });
    sinon.assert.calledOnceWithExactly(handle.dispose);
  });

  it('does not suggest verbose mode for a selected element outside the subtree', async () => {
    const page = createMockMcpPage();
    page.uniqueBackendNodeIdToMcpId = new Map();
    page.extraHandles = [];
    const {handle} = createMockElementHandle();
    handle.backendNodeId.resolves(1);
    page.pptrPage.$.resolves(handle);
    page.pptrPage.accessibility.snapshot.resolves(
      createMockAXNode('RootWebArea', {
        loaderId: '1',
        children: [
          createMockAXNode('button', {backendNodeId: 2}),
          createMockAXNode('navigation', {backendNodeId: 1, loaderId: '1'}),
        ],
      }),
    );

    const snapshot = await TextSnapshot.create(page, {
      selector: '#main-nav',
      verbose: false,
      devtoolsData: {cdpBackendNodeId: 2},
    });

    sinon.assert.calledOnceWithExactly(page.pptrPage.accessibility.snapshot, {
      includeIframes: true,
      interestingOnly: true,
    });
    assert.ok(snapshot.resolveCdpElementId(2));
    assert.strictEqual(snapshot.verbose, false);
    assert.strictEqual(snapshot.hasSelectedElement, false);
    assert.strictEqual(snapshot.selectedElementUid, undefined);
  });

  describe('when the selector container is pruned', () => {
    function setup() {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      const {handle} = createMockElementHandle();
      handle.backendNodeId.resolves(1);
      page.pptrPage.$.resolves(handle);
      page.pptrPage.accessibility.snapshot.resolves(
        createMockAXNode('RootWebArea', {
          children: [2, 3, 4].map(backendNodeId =>
            createMockAXNode('button', {backendNodeId}),
          ),
        }),
      );
      return page;
    }

    it('groups promoted children and suggests verbose mode for a pruned selection inside the subtree', async () => {
      const page = setup();
      page.pptrPage.cdpSession.send.resolves({
        node: {
          backendNodeId: 1,
          children: [{backendNodeId: 2}],
          shadowRoots: [{backendNodeId: 5, children: [{backendNodeId: 3}]}],
        },
      });
      const snapshot = await TextSnapshot.create(page, {
        selector: '#container',
        devtoolsData: {cdpBackendNodeId: 5},
      });
      assert.strictEqual(snapshot.root.role, 'generic');
      assert.deepStrictEqual(
        snapshot.root.children.map(node => node.backendNodeId),
        [2, 3],
      );
      assert.strictEqual(snapshot.hasSelectedElement, true);
      assert.strictEqual(snapshot.selectedElementUid, undefined);
      sinon.assert.calledOnceWithExactly(
        page.pptrPage.cdpSession.send,
        'DOM.describeNode',
        {backendNodeId: 1, depth: -1, pierce: true},
      );
    });

    it('reports no accessibility nodes for a selector with no exposed descendants', async () => {
      const page = setup();
      page.pptrPage.cdpSession.send.resolves({node: {backendNodeId: 1}});
      await assert.rejects(
        TextSnapshot.create(page, {selector: '#container'}),
        /No accessibility nodes for selector "#container"/,
      );
    });

    it('propagates DOM.describeNode failures for the selector', async () => {
      const page = setup();
      const error = new Error('Target closed');
      page.pptrPage.cdpSession.send.rejects(error);
      await assert.rejects(
        TextSnapshot.create(page, {selector: '#container'}),
        error,
      );
    });
  });

  it('rejects a missing selector without taking a full-page snapshot', async () => {
    const page = createMockMcpPage();
    page.pptrPage.$.resolves(null);
    await assert.rejects(
      TextSnapshot.create(page, {selector: '#missing'}),
      /No element matches selector "#missing"/,
    );
    sinon.assert.notCalled(page.pptrPage.accessibility.snapshot);
  });

  describe('rootUid scoping', () => {
    it('scopes the snapshot to the node matching rootUid and preserves selected element scoping', async () => {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      const tree = createMockAXNode('RootWebArea', {
        loaderId: '1',
        backendNodeId: 1,
        children: [
          createMockAXNode('button', {loaderId: '1', backendNodeId: 2}),
          createMockAXNode('navigation', {
            loaderId: '1',
            backendNodeId: 3,
            children: [
              createMockAXNode('link', {loaderId: '1', backendNodeId: 4}),
            ],
          }),
        ],
      });
      page.pptrPage.accessibility.snapshot.resolves(tree);

      const initial = await TextSnapshot.create(page);
      page.textSnapshot = initial;
      const navUid = initial.resolveCdpElementId(3);
      assert.ok(navUid);

      const scoped = await TextSnapshot.create(page, {
        rootUid: navUid,
        devtoolsData: {cdpBackendNodeId: 2},
      });
      assert.strictEqual(scoped.root.role, 'navigation');
      assert.strictEqual(scoped.root.id, navUid);
      assert.strictEqual(scoped.hasSelectedElement, false);
      assert.strictEqual(scoped.selectedElementUid, undefined);

      const scopedWithSelection = await TextSnapshot.create(page, {
        rootUid: navUid,
        devtoolsData: {cdpBackendNodeId: 4},
      });
      assert.strictEqual(scopedWithSelection.hasSelectedElement, true);
      assert.strictEqual(
        scopedWithSelection.selectedElementUid,
        scopedWithSelection.resolveCdpElementId(4),
      );
    });

    it('groups promoted children when a rootUid container is pruned in non-verbose mode', async () => {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      page.pptrPage.accessibility.snapshot.onFirstCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: '1',
          backendNodeId: 1,
          children: [
            createMockAXNode('generic', {
              loaderId: '1',
              backendNodeId: 10,
              children: [
                createMockAXNode('button', {loaderId: '1', backendNodeId: 11}),
              ],
            }),
          ],
        }),
      );
      page.pptrPage.accessibility.snapshot.onSecondCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: '1',
          backendNodeId: 1,
          children: [
            createMockAXNode('button', {loaderId: '1', backendNodeId: 11}),
            createMockAXNode('button', {loaderId: '1', backendNodeId: 12}),
          ],
        }),
      );
      page.pptrPage.cdpSession.send.resolves({
        node: {
          backendNodeId: 10,
          children: [{backendNodeId: 11}],
        },
      });

      const verboseSnapshot = await TextSnapshot.create(page, {verbose: true});
      page.textSnapshot = verboseSnapshot;
      const containerUid = verboseSnapshot.resolveCdpElementId(10);
      assert.ok(containerUid);

      const scoped = await TextSnapshot.create(page, {
        rootUid: containerUid,
        verbose: false,
      });
      assert.strictEqual(scoped.root.role, 'generic');
      assert.deepStrictEqual(
        scoped.root.children.map(node => node.backendNodeId),
        [11],
      );
    });

    it('rejects a missing rootUid without taking a snapshot or mutating page.textSnapshot', async () => {
      const page = createMockMcpPage();
      const existing = new TextSnapshot({
        root: {
          id: '1_0',
          role: 'RootWebArea',
          children: [],
          elementHandle: async () => null,
        },
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      });
      page.textSnapshot = existing;

      await assert.rejects(
        TextSnapshot.create(page, {rootUid: '99_99'}),
        /No element with uid "99_99" found in the previous snapshot/,
      );
      sinon.assert.notCalled(page.pptrPage.accessibility.snapshot);
      assert.strictEqual(page.textSnapshot, existing);
    });

    it('rejects an empty rootUid string instead of returning a full snapshot', async () => {
      const page = createMockMcpPage();
      await assert.rejects(
        TextSnapshot.create(page, {rootUid: ''}),
        /No element with uid "" found in the previous snapshot/,
      );
      sinon.assert.notCalled(page.pptrPage.accessibility.snapshot);
    });

    it('does not query main-frame DOM.describeNode for a missing cross-frame rootUid', async () => {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      page.pptrPage.accessibility.snapshot.onFirstCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: 'main',
          backendNodeId: 1,
          children: [
            createMockAXNode('RootWebArea', {
              loaderId: 'iframe',
              backendNodeId: 2,
              children: [
                createMockAXNode('navigation', {
                  loaderId: 'iframe',
                  backendNodeId: 10,
                }),
              ],
            }),
          ],
        }),
      );
      page.pptrPage.accessibility.snapshot.onSecondCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: 'main',
          backendNodeId: 1,
        }),
      );

      const initial = await TextSnapshot.create(page);
      page.textSnapshot = initial;
      const iframeNavUid = initial.resolveCdpElementId(10);
      assert.ok(iframeNavUid);

      await assert.rejects(
        TextSnapshot.create(page, {rootUid: iframeNavUid}),
        /No element with uid .* found in the current snapshot.*Take a full snapshot first/,
      );
      sinon.assert.notCalled(page.pptrPage.cdpSession.send);
    });

    it('does not query main-frame DOM.describeNode for DevTools selection on a cross-frame rootUid', async () => {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      const tree = createMockAXNode('RootWebArea', {
        loaderId: 'main',
        backendNodeId: 1,
        children: [
          createMockAXNode('RootWebArea', {
            loaderId: 'iframe',
            backendNodeId: 2,
            children: [
              createMockAXNode('navigation', {
                loaderId: 'iframe',
                backendNodeId: 10,
              }),
            ],
          }),
        ],
      });
      page.pptrPage.accessibility.snapshot.resolves(tree);

      const initial = await TextSnapshot.create(page);
      page.textSnapshot = initial;
      const iframeNavUid = initial.resolveCdpElementId(10);
      assert.ok(iframeNavUid);

      const scoped = await TextSnapshot.create(page, {
        rootUid: iframeNavUid,
        devtoolsData: {cdpBackendNodeId: 999},
      });
      assert.strictEqual(scoped.root.id, iframeNavUid);
      assert.strictEqual(scoped.hasSelectedElement, false);
      sinon.assert.notCalled(page.pptrPage.cdpSession.send);
    });

    it('throws an actionable error when a removed rootUid fails DOM.describeNode', async () => {
      const page = createMockMcpPage();
      page.uniqueBackendNodeIdToMcpId = new Map();
      page.extraHandles = [];
      page.pptrPage.accessibility.snapshot.onFirstCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: '1',
          backendNodeId: 1,
          children: [
            createMockAXNode('navigation', {loaderId: '1', backendNodeId: 10}),
          ],
        }),
      );
      page.pptrPage.accessibility.snapshot.onSecondCall().resolves(
        createMockAXNode('RootWebArea', {
          loaderId: '1',
          backendNodeId: 1,
        }),
      );
      page.pptrPage.cdpSession.send.rejects(
        new Error(
          'Protocol error (DOM.describeNode): Could not find node with given id',
        ),
      );

      const initial = await TextSnapshot.create(page);
      page.textSnapshot = initial;
      const navUid = initial.resolveCdpElementId(10);
      assert.ok(navUid);

      await assert.rejects(
        TextSnapshot.create(page, {rootUid: navUid}),
        /No element with uid .* found in the current snapshot.*Take a full snapshot first/,
      );
    });
  });

  it('releases the root handle when the accessibility snapshot fails', async () => {
    const page = createMockMcpPage();
    const {handle} = createMockElementHandle();
    page.pptrPage.$.resolves(handle);
    const error = new Error('Target closed');
    page.pptrPage.accessibility.snapshot.rejects(error);
    await assert.rejects(
      TextSnapshot.create(page, {selector: '#main-nav'}),
      error,
    );
    sinon.assert.calledOnceWithExactly(handle.dispose);
  });

  it('rejects a missing full accessibility tree', async () => {
    const page = createMockMcpPage();
    const {handle} = createMockElementHandle();
    page.pptrPage.$.resolves(handle);
    page.pptrPage.accessibility.snapshot.resolves(null);
    await assert.rejects(
      TextSnapshot.create(page, {selector: '#container'}),
      /Failed to create accessibility snapshot/,
    );
    sinon.assert.calledOnceWithExactly(handle.dispose);
  });

  it('does not assign uids to nodes without backendNodeId', async () => {
    const page = createMockMcpPage();
    page.uniqueBackendNodeIdToMcpId = new Map();
    page.extraHandles = [];
    const mockRoot = createMockAXNode('RootWebArea', {
      loaderId: '1',
      backendNodeId: 1,
      children: [
        createMockAXNode('paragraph', {
          loaderId: '1',
          backendNodeId: 2,
          children: [
            createMockAXNode('StaticText', {
              name: 'alpha',
              loaderId: '1',
            }),
          ],
        }),
        createMockAXNode('paragraph', {
          loaderId: '1',
          backendNodeId: 3,
          children: [
            createMockAXNode('StaticText', {
              name: 'beta',
              loaderId: '1',
            }),
          ],
        }),
      ],
    });
    page.pptrPage.accessibility.snapshot.resolves(mockRoot);

    const snapshot = await TextSnapshot.create(page, {verbose: true});
    const textNodes = [...snapshot.idToNode.values()].filter(
      node => node.role === 'StaticText',
    );

    assert.strictEqual(textNodes.length, 0);

    const paragraph1 = snapshot.idToNode.get('1_1');
    assert.strictEqual(paragraph1?.role, 'paragraph');
    assert.strictEqual(paragraph1?.children[0]?.role, 'StaticText');
    assert.strictEqual(paragraph1?.children[0]?.id, '');
    assert.strictEqual(paragraph1?.children[0]?.name, 'alpha');

    const paragraph2 = snapshot.idToNode.get('1_2');
    assert.strictEqual(paragraph2?.role, 'paragraph');
    assert.strictEqual(paragraph2?.children[0]?.role, 'StaticText');
    assert.strictEqual(paragraph2?.children[0]?.id, '');
    assert.strictEqual(paragraph2?.children[0]?.name, 'beta');

    assert.strictEqual(
      page.uniqueBackendNodeIdToMcpId.has('1_undefined'),
      false,
    );
    assert.strictEqual(
      page.uniqueBackendNodeIdToMcpId.has('undefined_undefined'),
      false,
    );
  });

  it('drops an unreadable retained handle even if disposal fails', async () => {
    const page = createMockMcpPage();
    const {handle} = createMockElementHandle();
    handle.backendNodeId.rejects(
      new Error(
        'Protocol error (DOM.describeNode): Cannot find context with specified id',
      ),
    );
    handle.dispose.rejects(new Error('Session closed'));
    page.extraHandles = [handle];
    page.uniqueBackendNodeIdToMcpId = new Map();
    page.pptrPage.accessibility.snapshot.resolves(
      createMockAXNode('RootWebArea', {loaderId: '1'}),
    );

    const snapshot = await TextSnapshot.create(page);

    assert.strictEqual(snapshot.root.role, 'RootWebArea');
    assert.deepStrictEqual(page.extraHandles, []);
    sinon.assert.calledOnceWithExactly(handle.dispose);
  });
});
