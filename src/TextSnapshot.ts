// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {McpPage} from './McpPage.js';
import type {
  Protocol,
  SerializedAXNode,
  ElementHandle,
} from './third_party/browser.js';
import type {DevToolsData, SnapshotScope} from './tools/ToolDefinition.js';
import type {TextSnapshotNode} from './types.js';
import {logger} from './utils/logger.js';
import {withTimeout} from './utils/timeout.js';

const ACCESSIBILITY_SNAPSHOT_TIMEOUT_MS = 10_000;

/**
 * InlineTextBox nodes are layout line fragments of a StaticText node. They
 * repeat the parent text, have no backendNodeId and cannot be targeted by
 * tools. Puppeteer only serializes them for non-interesting-only snapshots.
 */
function isLayoutOnlyNode(node: SerializedAXNode): boolean {
  return node.role === 'InlineTextBox';
}

async function findDescendantNodes(
  page: McpPage,
  backendNodeId: number | undefined,
  source: 'selector' | 'extraHandle',
): Promise<Set<number>> {
  const descendantIds = new Set<number>();
  if (!backendNodeId) {
    return descendantIds;
  }
  try {
    // @ts-expect-error internal API
    const client = page.pptrPage._client();
    if (client) {
      const {node}: {node: Protocol.DOM.Node} = await client.send(
        'DOM.describeNode',
        {
          backendNodeId,
          depth: -1,
          pierce: true,
        },
      );
      const collect = (node: Protocol.DOM.Node): void => {
        if (node.backendNodeId && node.backendNodeId !== backendNodeId) {
          descendantIds.add(node.backendNodeId);
        }
        for (const child of node.children ?? []) {
          collect(child);
        }
        if (source === 'selector') {
          for (const shadow of node.shadowRoots ?? []) {
            collect(shadow);
          }
        }
      };
      collect(node);
    }
  } catch (e) {
    if (source === 'selector') {
      throw e;
    }
    logger?.(
      `Failed to collect descendants for backend node ${backendNodeId}`,
      e,
    );
  }
  return descendantIds;
}

export class TextSnapshot {
  static nextSnapshotId = 1;

  static resetCounter(): void {
    TextSnapshot.nextSnapshotId = 1;
  }

  root: TextSnapshotNode;
  idToNode: Map<string, TextSnapshotNode>;
  snapshotId: string;
  selectedElementUid?: string;
  hasSelectedElement: boolean;
  verbose: boolean;

  constructor(data: {
    root: TextSnapshotNode;
    idToNode: Map<string, TextSnapshotNode>;
    snapshotId: string;
    hasSelectedElement: boolean;
    verbose: boolean;
    selectedElementUid?: string;
  }) {
    this.root = data.root;
    this.idToNode = data.idToNode;
    this.snapshotId = data.snapshotId;
    this.selectedElementUid = data.selectedElementUid;
    this.hasSelectedElement = data.hasSelectedElement;
    this.verbose = data.verbose;
  }

  static async create(
    page: McpPage,
    options: SnapshotScope & {
      verbose?: boolean;
      devtoolsData?: DevToolsData;
      extraHandles?: ElementHandle[];
    } = {},
  ): Promise<TextSnapshot> {
    const verbose = options.verbose ?? false;
    let previousRootNode: TextSnapshotNode | undefined;
    if (options.rootUid !== undefined) {
      previousRootNode = page.textSnapshot?.idToNode.get(options.rootUid);
      if (!previousRootNode) {
        throw new Error(
          `No element with uid "${options.rootUid}" found in the previous snapshot. Take a full snapshot first.`,
        );
      }
    }
    await using root = options.selector
      ? await page.pptrPage.$(options.selector)
      : undefined;
    if (options.selector && !root) {
      throw new Error(`No element matches selector "${options.selector}".`);
    }
    const rootNode = await withTimeout(
      page.pptrPage.accessibility.snapshot({
        includeIframes: true,
        interestingOnly: !verbose,
      }),
      {
        timeout: ACCESSIBILITY_SNAPSHOT_TIMEOUT_MS,
        message: `Timed out after ${ACCESSIBILITY_SNAPSHOT_TIMEOUT_MS}ms waiting for the accessibility tree. The page may have a pending navigation or a crashed renderer. Navigate or reload the page, or select another page.`,
      },
    );
    if (!rootNode) {
      throw new Error('Failed to create accessibility snapshot');
    }

    const {uniqueBackendNodeIdToMcpId} = page;
    const snapshotId = TextSnapshot.nextSnapshotId++;
    // Iterate through the whole accessibility node tree and assign node ids that
    // will be used for the tree serialization and mapping ids back to nodes.
    let idCounter = 0;
    const idToNode = new Map<string, TextSnapshotNode>();
    const seenUniqueIds = new Set<string>();
    const seenBackendNodeIds = new Set<number>();

    const assignIds = (node: SerializedAXNode): TextSnapshotNode => {
      let id = '';
      // @ts-expect-error untyped backendNodeId.
      const backendNodeId: number | undefined = node.backendNodeId;
      if (backendNodeId !== undefined) {
        // @ts-expect-error untyped loaderId.
        const uniqueBackendId = `${node.loaderId}_${backendNodeId}`;
        const existingMcpId = uniqueBackendNodeIdToMcpId.get(uniqueBackendId);
        if (existingMcpId !== undefined) {
          // Re-use MCP exposed ID if the uniqueId is the same.
          id = existingMcpId;
        } else {
          // Only generate a new ID if we have not seen the node before.
          id = `${snapshotId}_${idCounter++}`;
          uniqueBackendNodeIdToMcpId.set(uniqueBackendId, id);
        }
        seenUniqueIds.add(uniqueBackendId);
        seenBackendNodeIds.add(backendNodeId);
      }

      const nodeWithId: TextSnapshotNode = {
        ...node,
        id,
        children: node.children
          ? node.children
              .filter(child => !isLayoutOnlyNode(child))
              .map(child => assignIds(child))
          : [],
      };

      // The AXNode for an option doesn't contain its `value`.
      // Therefore, set text content of the option as value.
      if (node.role === 'option') {
        const optionText = node.name;
        if (optionText) {
          nodeWithId.value = optionText.toString();
        }
      }

      if (id) {
        idToNode.set(nodeWithId.id, nodeWithId);
      }
      return nodeWithId;
    };

    const rootNodeWithId = assignIds(rootNode);

    await TextSnapshot.#insertExtraNodes(
      page,
      idToNode,
      seenUniqueIds,
      snapshotId,
      idCounter,
      rootNodeWithId,
      seenBackendNodeIds,
      options.extraHandles ?? [],
    );

    let outputRoot = rootNodeWithId;
    const backendNodeId =
      (await root?.backendNodeId()) ?? previousRootNode?.backendNodeId;
    const scopeLabel = options.selector
      ? `selector "${options.selector}"`
      : options.rootUid !== undefined
        ? `uid "${options.rootUid}"`
        : undefined;
    const isMainFrameScope =
      options.rootUid === undefined ||
      previousRootNode?.loaderId === rootNodeWithId.loaderId ||
      previousRootNode?.loaderId === undefined;
    let descendants: Set<number> | undefined;
    if (scopeLabel) {
      const selected =
        options.rootUid !== undefined
          ? idToNode.get(options.rootUid)
          : backendNodeId !== undefined
            ? idToNode
                .values()
                .find(
                  node =>
                    node.backendNodeId === backendNodeId &&
                    (node.loaderId === rootNodeWithId.loaderId ||
                      node.loaderId === undefined),
                )
            : undefined;
      if (selected) {
        outputRoot = selected;
      } else {
        if (!isMainFrameScope) {
          throw new Error(
            `No element with uid "${options.rootUid}" found in the current snapshot. The element may have been removed from the page. Take a full snapshot first.`,
          );
        }
        // Compact trees can promote several children past an uninteresting container.
        try {
          descendants = await findDescendantNodes(
            page,
            backendNodeId,
            'selector',
          );
        } catch (error) {
          if (
            options.rootUid !== undefined &&
            error instanceof Error &&
            /Could not find node with given id|No node with given id/i.test(
              error.message,
            )
          ) {
            throw new Error(
              `No element with uid "${options.rootUid}" found in the current snapshot. The element may have been removed from the page. Take a full snapshot first.`,
              {cause: error},
            );
          }
          throw error;
        }
        const scopedIds = descendants;
        const children: TextSnapshotNode[] = [];
        const collect = (node: TextSnapshotNode): void => {
          if (node !== rootNodeWithId && node.role === 'RootWebArea') {
            return;
          }
          if (node.backendNodeId && scopedIds.has(node.backendNodeId)) {
            children.push(node);
            return;
          }
          for (const child of node.children) {
            collect(child);
          }
        };
        collect(rootNodeWithId);
        if (!children.length) {
          throw new Error(`No accessibility nodes for ${scopeLabel}.`);
        }
        outputRoot = {
          id: '',
          role: 'generic',
          children,
          elementHandle: async () => null,
        };
      }
    }
    const snapshot = new TextSnapshot({
      root: outputRoot,
      snapshotId: String(snapshotId),
      idToNode,
      hasSelectedElement: false,
      verbose,
    });

    const data = options.devtoolsData ?? (await page.getDevToolsData());
    if (data?.cdpBackendNodeId) {
      const selectedId = data.cdpBackendNodeId;
      const uid = snapshot.resolveCdpElementId(selectedId);
      if (!scopeLabel) {
        snapshot.hasSelectedElement = true;
        snapshot.selectedElementUid = uid;
      } else if (uid) {
        const containsUid = (node: TextSnapshotNode): boolean =>
          node.id === uid || node.children.some(containsUid);
        if (containsUid(outputRoot)) {
          snapshot.hasSelectedElement = true;
          snapshot.selectedElementUid = uid;
        }
      } else if (!verbose && backendNodeId !== undefined && isMainFrameScope) {
        descendants ??= await findDescendantNodes(
          page,
          backendNodeId,
          'selector',
        );
        snapshot.hasSelectedElement =
          selectedId === backendNodeId || descendants.has(selectedId);
      }
    }

    // Clean up unique IDs that we did not see anymore.
    for (const key of uniqueBackendNodeIdToMcpId.keys()) {
      if (!seenUniqueIds.has(key)) {
        uniqueBackendNodeIdToMcpId.delete(key);
      }
    }

    return snapshot;
  }

  resolveCdpElementId(cdpBackendNodeId: number): string | undefined {
    if (!cdpBackendNodeId) {
      logger?.('no cdpBackendNodeId');
      return;
    }
    // TODO: index by backendNodeId instead.
    return this.idToNode
      .values()
      .find(node => node.backendNodeId === cdpBackendNodeId)?.id;
  }

  // ExtraHandles represent DOM nodes which might not be part of the accessibility tree, e.g. DOM nodes
  // returned by third-party developer tools. We insert them into the tree by finding the closest ancestor
  // in the tree and inserting the node as a child. The ancestor's child nodes are re-parented if necessary.
  static async #insertExtraNodes(
    page: McpPage,
    idToNode: Map<string, TextSnapshotNode>,
    seenUniqueIds: Set<string>,
    snapshotId: number,
    idCounter: number,
    rootNodeWithId: TextSnapshotNode,
    seenBackendNodeIds: Set<number>,
    extraHandles: ElementHandle[],
  ): Promise<void> {
    const {uniqueBackendNodeIdToMcpId} = page;

    const createExtraNode = (
      handle: ElementHandle,
      backendNodeId: number,
      tagValue: string,
    ): TextSnapshotNode | null => {
      const uniqueBackendId = `custom_${backendNodeId}`;
      if (seenUniqueIds.has(uniqueBackendId)) {
        return null;
      }
      seenBackendNodeIds.add(backendNodeId);

      let id = '';
      const mcpId = uniqueBackendNodeIdToMcpId.get(uniqueBackendId);
      if (mcpId !== undefined) {
        id = mcpId;
      } else {
        id = `${snapshotId}_${idCounter++}`;
        uniqueBackendNodeIdToMcpId.set(uniqueBackendId, id);
      }
      seenUniqueIds.add(uniqueBackendId);

      const extraNode: TextSnapshotNode = {
        role: tagValue,
        id,
        backendNodeId,
        children: [],
        // Callers dispose their handle, so keep the page-owned one alive.
        elementHandle: () => handle.evaluateHandle(element => element),
      };
      return extraNode;
    };

    const findAncestorNode = async (
      handle: ElementHandle,
    ): Promise<TextSnapshotNode | null> => {
      let ancestorHandle = await handle.evaluateHandle(el => el.parentElement);
      using stack = new DisposableStack();

      while (ancestorHandle) {
        stack.use(ancestorHandle);

        const ancestorElement = ancestorHandle.asElement();
        if (!ancestorElement) {
          return null;
        }

        const ancestorBackendId = await ancestorElement.backendNodeId();
        if (ancestorBackendId) {
          const ancestorNode = idToNode
            .values()
            .find(node => node.backendNodeId === ancestorBackendId);
          if (ancestorNode) {
            return ancestorNode;
          }
        }

        const nextHandle = await ancestorElement.evaluateHandle(
          el => el.parentElement,
        );
        ancestorHandle = nextHandle;
      }
      return null;
    };

    const moveChildNodes = (
      attachTarget: TextSnapshotNode,
      extraNode: TextSnapshotNode,
      descendantIds: Set<number>,
    ): number => {
      let firstMovedIndex = -1;
      if (descendantIds.size > 0 && attachTarget.children) {
        const remainingChildren: TextSnapshotNode[] = [];
        for (const child of attachTarget.children) {
          if (child.backendNodeId && descendantIds.has(child.backendNodeId)) {
            if (firstMovedIndex === -1) {
              firstMovedIndex = remainingChildren.length;
            }
            extraNode.children.push(child);
          } else {
            remainingChildren.push(child);
          }
        }
        attachTarget.children = remainingChildren;
      }
      return firstMovedIndex !== -1
        ? firstMovedIndex
        : attachTarget.children
          ? attachTarget.children.length
          : 0;
    };

    if (extraHandles.length) {
      page.extraHandles = extraHandles;
    }
    const reorgInfo: Array<{
      extraNode: TextSnapshotNode;
      attachTarget: TextSnapshotNode;
      descendantIds: Set<number>;
    }> = [];

    const discardHandle = async (handle: ElementHandle): Promise<void> => {
      page.extraHandles = page.extraHandles.filter(item => item !== handle);
      try {
        await handle.dispose();
      } catch (error) {
        logger?.('Failed to dispose a retained snapshot element', error);
      }
    };

    for (const handle of page.extraHandles) {
      // An iframe can disappear even when the main document stays alive.
      // Resolve the handle before recording any IDs for this snapshot.
      let backendNodeId: number;
      let tagValue: string;
      let attachTarget: TextSnapshotNode;
      try {
        backendNodeId = await handle.backendNodeId();
        const {isConnected, localName} = await handle.evaluate(element => ({
          isConnected: element.isConnected,
          localName: element.localName,
        }));
        if (!isConnected && !extraHandles.length) {
          await discardHandle(handle);
          continue;
        }
        if (!backendNodeId || seenBackendNodeIds.has(backendNodeId)) {
          continue;
        }
        tagValue = localName;
        attachTarget = (await findAncestorNode(handle)) ?? rootNodeWithId;
      } catch (error) {
        if (extraHandles.length) {
          throw error;
        }
        logger?.('Failed to read a retained snapshot element', error);
        await discardHandle(handle);
        continue;
      }
      const extraNode = createExtraNode(handle, backendNodeId, tagValue);
      if (!extraNode) {
        continue;
      }
      idToNode.set(extraNode.id, extraNode);
      const descendantIds = await findDescendantNodes(
        page,
        extraNode.backendNodeId,
        'extraHandle',
      );
      reorgInfo.push({extraNode, attachTarget, descendantIds});
    }

    for (const {extraNode, attachTarget, descendantIds} of reorgInfo) {
      const index = moveChildNodes(attachTarget, extraNode, descendantIds);
      attachTarget.children.splice(index, 0, extraNode);
    }
  }
}
