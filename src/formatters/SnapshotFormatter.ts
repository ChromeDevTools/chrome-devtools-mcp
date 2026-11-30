/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {TextSnapshot} from '../TextSnapshot.js';
import type {
  SnapshotJsonNode,
  SnapshotPrimitiveAttribute,
} from '../tools/outputSchemas.js';
import type {TextSnapshotNode} from '../types.js';
import {truncateUrl} from '../utils/text.js';

export class SnapshotFormatter {
  #snapshot: TextSnapshot;

  constructor(snapshot: TextSnapshot) {
    this.#snapshot = snapshot;
  }

  toString(): string {
    const chunks: string[] = [];
    const root = this.#snapshot.root;

    // Top-level content of the snapshot.
    if (
      !this.#snapshot.verbose &&
      this.#snapshot.hasSelectedElement &&
      !this.#snapshot.selectedElementUid
    ) {
      chunks.push(`Note: there is a selected element in the DevTools Elements panel but it is not included into the current a11y tree snapshot.
Get a verbose snapshot to include all elements if you are interested in the selected element.\n\n`);
    }

    chunks.push(this.#formatNode(root, 0));
    return chunks.join('');
  }

  toJSON(): SnapshotJsonNode {
    return this.#nodeToJSON(this.#snapshot.root);
  }

  #formatNode(node: TextSnapshotNode, depth = 0): string {
    const chunks: string[] = [];
    const attributes = this.#getAttributes(node);
    const line =
      ' '.repeat(depth * 2) +
      attributes.join(' ') +
      (node.id && node.id === this.#snapshot.selectedElementUid
        ? ' [selected in the DevTools Elements panel]'
        : '') +
      '\n';
    chunks.push(line);

    if (!this.#hasRedundantTextChildren(node)) {
      const collapsedOptions = this.#selectCollapsedComboboxOptions(node);
      if (collapsedOptions) {
        for (const child of collapsedOptions.visible) {
          chunks.push(this.#formatNode(child, depth + 1));
        }
        chunks.push(
          ' '.repeat((depth + 1) * 2) +
            `... (${collapsedOptions.omittedCount} more options; use verbose=true to list all)\n`,
        );
      } else {
        for (const child of node.children) {
          chunks.push(this.#formatNode(child, depth + 1));
        }
      }
    }
    return chunks.join('');
  }

  #selectCollapsedComboboxOptions(
    node: TextSnapshotNode,
  ): {visible: TextSnapshotNode[]; omittedCount: number} | undefined {
    if (
      this.#snapshot.verbose ||
      node.role !== 'combobox' ||
      node.expanded === true ||
      node.children.length <= MAX_COLLAPSED_COMBOBOX_OPTIONS
    ) {
      return undefined;
    }

    for (const child of node.children) {
      if (child.role !== 'option' || child.children.length !== 0) {
        return undefined;
      }
    }

    const keepIndices = new Set<number>();
    node.children.forEach((child, index) => {
      if (
        child.selected === true ||
        (child.id && child.id === this.#snapshot.selectedElementUid)
      ) {
        keepIndices.add(index);
      }
    });

    for (
      let i = 0;
      i < node.children.length && keepIndices.size < COLLAPSED_COMBOBOX_SAMPLE;
      i++
    ) {
      keepIndices.add(i);
    }

    const visible: TextSnapshotNode[] = [];
    for (let i = 0; i < node.children.length; i++) {
      if (keepIndices.has(i)) {
        visible.push(node.children[i]);
      }
    }

    const omittedCount = node.children.length - visible.length;
    if (omittedCount <= 0) {
      return undefined;
    }
    return {visible, omittedCount};
  }

  #hasRedundantTextChildren(node: TextSnapshotNode): boolean {
    if (this.#snapshot.verbose || !node.name || node.children.length === 0) {
      return false;
    }
    let text = '';
    for (const child of node.children) {
      if (
        (child.role !== 'StaticText' && child.role !== 'LineBreak') ||
        child.children.length !== 0 ||
        child.id === this.#snapshot.selectedElementUid
      ) {
        return false;
      }
      if (child.role === 'StaticText') {
        text += child.name ?? '';
      }
    }
    return stripWhitespace(text) === stripWhitespace(node.name);
  }

  #nodeToJSON(node: TextSnapshotNode): SnapshotJsonNode {
    const rawAttrs = this.#getAttributesMap(node);
    const children = node.children.map(child => this.#nodeToJSON(child));
    const result: SnapshotJsonNode = structuredClone(rawAttrs);
    if (children.length > 0) {
      result.children = children;
    }
    return result;
  }

  #getAttributes(serializedAXNodeRoot: TextSnapshotNode): string[] {
    const attributes: string[] = [];
    if (serializedAXNodeRoot.id) {
      attributes.push(`uid=${serializedAXNodeRoot.id}`);
    }

    if (
      serializedAXNodeRoot.role &&
      serializedAXNodeRoot.role !== 'StaticText'
    ) {
      attributes.push(
        serializedAXNodeRoot.role === 'none'
          ? 'ignored'
          : serializedAXNodeRoot.role,
      );
    }
    if (serializedAXNodeRoot.name) {
      attributes.push(`"${serializedAXNodeRoot.name}"`);
    }

    const simpleAttrs = this.#getAttributesMap(
      serializedAXNodeRoot,
      /* excludeSpecial */ true,
    );

    const isOption = serializedAXNodeRoot.role === 'option';
    for (const attr of Object.keys(serializedAXNodeRoot).sort()) {
      if (excludedAttributes.has(attr)) {
        continue;
      }

      const mapped = booleanPropertyMap[attr];
      if (
        mapped &&
        simpleAttrs[mapped] &&
        !(isOption && mapped === 'selectable')
      ) {
        attributes.push(mapped);
      }

      const val = simpleAttrs[attr];
      if (isOption && attr === 'value' && val === serializedAXNodeRoot.name) {
        continue;
      }
      if (val === true) {
        attributes.push(attr);
      } else if (typeof val === 'string' || typeof val === 'number') {
        attributes.push(`${attr}="${val}"`);
      }
    }

    return attributes;
  }

  #getAttributesMap(
    node: TextSnapshotNode,
    excludeSpecial = false,
  ): Record<string, SnapshotPrimitiveAttribute> {
    const result: Record<string, SnapshotPrimitiveAttribute> = {};
    if (!excludeSpecial) {
      if (node.id) {
        result.id = node.id;
      }
      if (node.role) {
        result.role = node.role;
      }
      if (node.name) {
        result.name = node.name;
      }
    }

    // Re-implementing the exact logic from original function for #getAttributes to be safe:
    return {
      ...result,
      ...this.#extractedAttributes(node),
    };
  }

  #extractedAttributes(
    node: TextSnapshotNode,
  ): Record<string, SnapshotPrimitiveAttribute> {
    const result: Record<string, SnapshotPrimitiveAttribute> = {};

    for (const attr of Object.keys(node).sort()) {
      if (excludedAttributes.has(attr)) {
        continue;
      }
      const value = (node as unknown as Record<string, unknown>)[attr];
      if (typeof value === 'boolean') {
        if (booleanPropertyMap[attr]) {
          result[booleanPropertyMap[attr]] = true;
        }
        if (value) {
          result[attr] = true;
        }
      } else if (attr === 'url' && typeof value === 'string') {
        // Keep other URLs whole: the snapshot is their only full copy.
        result[attr] = value.startsWith('data:') ? truncateUrl(value) : value;
      } else if (typeof value === 'string' || typeof value === 'number') {
        result[attr] = value;
      }
    }
    return result;
  }
}

const MAX_COLLAPSED_COMBOBOX_OPTIONS = 10;
const COLLAPSED_COMBOBOX_SAMPLE = 5;

const booleanPropertyMap: Record<string, string> = {
  disabled: 'disableable',
  expanded: 'expandable',
  focused: 'focusable',
  selected: 'selectable',
};

const excludedAttributes = new Set([
  'id',
  'role',
  'name',
  'elementHandle',
  'children',
  'backendNodeId',
  'loaderId',
]);

function stripWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}
