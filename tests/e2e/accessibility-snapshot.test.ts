// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {afterEach, describe, it} from 'node:test';
import sinon from 'sinon';

import {TextSnapshot} from '../../src/TextSnapshot.js';
import type {TextSnapshotNode} from '../../src/types.js';
import {html, withMcpContext} from '../utils.js';

describe('TextSnapshot', () => {
  afterEach(() => {
    TextSnapshot.resetCounter();
  });

  it('creates a snapshot', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(html`<button>Click me</button>`);

      const snapshot = await TextSnapshot.create(page);

      assert.ok(snapshot);
      assert.strictEqual(snapshot.snapshotId, '1');
      assert.ok(snapshot.root);

      let foundButton = false;
      for (const node of snapshot.idToNode.values()) {
        if (node.role === 'button' && node.name === 'Click me') {
          foundButton = true;
          break;
        }
      }
      assert.ok(foundButton, 'Button should be in the snapshot');
    });
  });

  it('drops InlineTextBox nodes from verbose snapshots', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(
        html`<p style="width: 40px">Some wrapped text content</p>`,
      );

      const snapshot = await TextSnapshot.create(page, {verbose: true});

      let staticTextNode: TextSnapshotNode | undefined;
      for (const node of snapshot.idToNode.values()) {
        assert.notStrictEqual(node.role, 'InlineTextBox');
        if (node.role === 'StaticText') {
          staticTextNode = node;
        }
      }
      assert.ok(staticTextNode, 'StaticText node should be in the snapshot');
      assert.strictEqual(staticTextNode.name, 'Some wrapped text content');
      assert.deepStrictEqual(staticTextNode.children, []);
    });
  });

  it('releases extra handles only when navigation replaces the document', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.goto(
        'data:text/html,<div role="none"></div><button>Go</button>',
      );
      using handle = await page.pptrPage.$('div');
      assert.ok(handle);
      const dispose = sinon.spy(handle, 'dispose');
      const id = await handle.backendNodeId();
      const snapshot = await TextSnapshot.create(page, {
        extraHandles: [handle],
      });
      page.textSnapshot = snapshot;
      const uid = snapshot.resolveCdpElementId(id);
      assert.ok(uid);

      await page.pptrPage.evaluate(() => {
        location.hash = 'section';
      });
      assert.strictEqual(page.textSnapshot, snapshot);
      assert.strictEqual(
        (await TextSnapshot.create(page)).resolveCdpElementId(id),
        uid,
      );

      await page.pptrPage.reload();
      sinon.assert.calledOnceWithExactly(dispose);
      assert.strictEqual(page.textSnapshot, null);
      assert.deepStrictEqual(page.extraHandles, []);
      assert.strictEqual(page.uniqueBackendNodeIdToMcpId.size, 0);
      const refreshed = await TextSnapshot.create(page);
      assert.match(JSON.stringify(refreshed.root), /Go/);
    });
  });

  it('prunes detached extra handles while retaining live ones', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(
        html`<div role="none"></div><span role="none"></span>`,
      );
      using removed = await page.pptrPage.$('div');
      using retained = await page.pptrPage.$('span');
      assert.ok(removed);
      assert.ok(retained);
      const id = await retained.backendNodeId();
      const snapshot = await TextSnapshot.create(page, {
        extraHandles: [removed, retained],
      });
      const uid = snapshot.resolveCdpElementId(id);
      assert.ok(uid);

      const dispose = sinon.spy(removed, 'dispose');
      await removed.evaluate(element => element.remove());
      const next = await TextSnapshot.create(page);
      sinon.assert.calledOnceWithExactly(dispose);
      assert.deepStrictEqual(page.extraHandles, [retained]);
      assert.strictEqual(next.resolveCdpElementId(id), uid);
    });
  });

  it('keeps extra node UIDs usable after disposing action handles', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(html`
        <div
          id="target"
          role="none"
          style="width: 100px; height: 100px"
          data-clicks="0"
          onclick="this.dataset.clicks++"
        ></div>
      `);
      using retainedHandle = await page.pptrPage.$('#target');
      assert.ok(retainedHandle);
      const backendNodeId = await retainedHandle.backendNodeId();
      page.textSnapshot = await TextSnapshot.create(page, {
        extraHandles: [retainedHandle],
      });
      const uid = page.textSnapshot.resolveCdpElementId(backendNodeId);
      assert.ok(uid);

      for (let i = 0; i < 2; i++) {
        using actionHandle = await page.getElementByUid(uid);
        await actionHandle.click();
      }

      page.textSnapshot = await TextSnapshot.create(page);
      assert.strictEqual(
        page.textSnapshot.resolveCdpElementId(backendNodeId),
        uid,
      );
      assert.strictEqual(
        await retainedHandle.evaluate(element =>
          element.getAttribute('data-clicks'),
        ),
        '2',
      );
    });
  });

  it('keeps retained extra handles outside the selected subtree out of the snapshot', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(html`
        <div
          id="outside"
          role="none"
          ><button>Outside</button></div
        >
        <div id="component">
          <div
            id="inside"
            role="none"
            ><button>Inside</button></div
          >
          <button>Sibling</button></div
        >
      `);
      const outside = await page.pptrPage.$('#outside');
      const inside = await page.pptrPage.$('#inside');
      assert.ok(outside);
      assert.ok(inside);
      page.extraHandles = [outside, inside];
      const outsideId = await outside.backendNodeId();
      const insideId = await inside.backendNodeId();

      const snapshot = await TextSnapshot.create(page, {
        selector: '#component',
      });

      const output = JSON.stringify(snapshot.root);
      assert.match(output, /Sibling/);
      assert.match(output, /Inside/);
      assert.doesNotMatch(output, /Outside/);
      assert.ok(snapshot.resolveCdpElementId(outsideId));
      assert.ok(snapshot.resolveCdpElementId(insideId));
      assert.deepStrictEqual(page.extraHandles, [outside, inside]);
      assert.strictEqual(await outside.evaluate(el => el.id), 'outside');
      const full = await TextSnapshot.create(page);
      assert.ok(full.resolveCdpElementId(outsideId));
    });
  });

  it('inserts extraHandles into the snapshot correctly', async () => {
    await withMcpContext(async (_response, context) => {
      const page = context.getSelectedMcpPage();
      await page.pptrPage.setContent(html`
        <div
          id="parent"
          role="main"
        >
          <div
            id="middle"
            role="none"
          >
            <button id="child">Click me</button>
          </div>
        </div>
      `);

      const middleHandle = await page.pptrPage.$('#middle');
      if (!middleHandle) {
        throw new Error('middle element not found');
      }

      const backendNodeId = await middleHandle.backendNodeId();
      if (!backendNodeId) {
        throw new Error('Failed to get backendNodeId');
      }

      // Verify it is not in the snapshot by default (due to role="none")
      const snapshotBefore = await TextSnapshot.create(page, {
        verbose: false,
        extraHandles: [],
      });

      let foundMiddleBefore = false;
      for (const node of snapshotBefore.idToNode.values()) {
        if (node.backendNodeId === backendNodeId) {
          foundMiddleBefore = true;
          break;
        }
      }
      assert.ok(
        !foundMiddleBefore,
        'Middle element should NOT be in the snapshot when not passed as extra handle',
      );

      // Now take snapshot with extra handle
      const snapshot = await TextSnapshot.create(page, {
        verbose: false,
        extraHandles: [middleHandle],
      });

      // Find the extra node in idToNode
      let extraNode: TextSnapshotNode | undefined;
      for (const node of snapshot.idToNode.values()) {
        if (node.backendNodeId === backendNodeId) {
          extraNode = node;
          break;
        }
      }

      assert.ok(extraNode, 'Extra node should be in the snapshot');
      assert.strictEqual(
        extraNode.role,
        'div',
        'Extra node should have role "div"',
      );

      // Check if the child was moved to extraNode
      const childHandle = await page.pptrPage.$('#child');
      if (!childHandle) {
        throw new Error('child element not found');
      }
      const childBackendNodeId = await childHandle.backendNodeId();

      let foundChild = false;
      for (const child of extraNode.children) {
        if (child.backendNodeId === childBackendNodeId) {
          foundChild = true;
          break;
        }
      }
      assert.ok(
        foundChild,
        'Child node should be moved to extra node children',
      );

      // Find parent node in snapshot
      const parentHandle = await page.pptrPage.$('#parent');
      if (!parentHandle) {
        throw new Error('parent element not found');
      }
      const parentBackendId = await parentHandle.backendNodeId();

      let parentNode: TextSnapshotNode | undefined;
      for (const node of snapshot.idToNode.values()) {
        if (node.backendNodeId === parentBackendId) {
          parentNode = node;
          break;
        }
      }

      assert.ok(parentNode, 'Parent node should be in snapshot');

      // Check that child is NOT a child of parent anymore
      let foundChildInParent = false;
      for (const child of parentNode.children) {
        if (child.backendNodeId === childBackendNodeId) {
          foundChildInParent = true;
          break;
        }
      }
      assert.ok(
        !foundChildInParent,
        'Child node should NOT be in parent children',
      );

      // Check that middle IS a child of parent
      let foundMiddleInParent = false;
      for (const child of parentNode.children) {
        if (child.backendNodeId === backendNodeId) {
          foundMiddleInParent = true;
          break;
        }
      }
      assert.ok(
        foundMiddleInParent,
        'Middle node should be in parent children',
      );
    });
  });
});
