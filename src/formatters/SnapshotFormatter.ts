// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {TextSnapshot} from '../TextSnapshot.js';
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

  toJSON(): object {
    return this.#nodeToJSON(this.#snapshot.root);
  }

  #shouldSkipNode(node: TextSnapshotNode): boolean {
    return (
      !this.#snapshot.verbose &&
      node.role === 'LineBreak' &&
      node.id !== this.#snapshot.selectedElementUid
    );
  }

  #getOrigin(url?: string): string | undefined {
    if (!url) {
      return undefined;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid URLs.
    }
    return undefined;
  }

  #formatNode(node: TextSnapshotNode, depth = 0, origin?: string): string {
    if (depth > 0 && this.#shouldSkipNode(node)) {
      return '';
    }
    const isRootWebArea = node.role === 'RootWebArea';
    const nodeOrigin = isRootWebArea ? undefined : origin;
    const childOrigin = isRootWebArea ? this.#getOrigin(node.url) : origin;

    const chunks: string[] = [];
    const attributes = this.#getAttributes(node, nodeOrigin);
    const line =
      ' '.repeat(depth * 2) +
      attributes.join(' ') +
      (node.id && node.id === this.#snapshot.selectedElementUid
        ? ' [selected in the DevTools Elements panel]'
        : '') +
      '\n';
    chunks.push(line);

    if (!this.#hasRedundantTextChildren(node)) {
      for (const child of node.children) {
        chunks.push(this.#formatNode(child, depth + 1, childOrigin));
      }
    }
    return chunks.join('');
  }

  #hasRedundantTextChildren(node: TextSnapshotNode): boolean {
    if (this.#snapshot.verbose || !node.name || node.children.length === 0) {
      return false;
    }
    let text = '';
    for (const child of node.children) {
      if (this.#shouldSkipNode(child)) {
        continue;
      }
      if (
        child.role !== 'StaticText' ||
        child.children.length !== 0 ||
        child.id === this.#snapshot.selectedElementUid
      ) {
        return false;
      }
      text += child.name ?? '';
    }
    return stripWhitespace(text) === stripWhitespace(node.name);
  }

  #nodeToJSON(node: TextSnapshotNode, origin?: string): object {
    const isRootWebArea = node.role === 'RootWebArea';
    const nodeOrigin = isRootWebArea ? undefined : origin;
    const childOrigin = isRootWebArea ? this.#getOrigin(node.url) : origin;

    const rawAttrs = this.#getAttributesMap(node, false, nodeOrigin);
    const children = node.children
      .filter(child => !this.#shouldSkipNode(child))
      .map(child => this.#nodeToJSON(child, childOrigin));
    const result: Record<string, unknown> = structuredClone(rawAttrs);
    if (children.length > 0) {
      result.children = children;
    }
    return result;
  }

  #getAttributes(
    serializedAXNodeRoot: TextSnapshotNode,
    origin?: string,
  ): string[] {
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
      origin,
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
    origin?: string,
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};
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
      ...this.#extractedAttributes(node, origin),
    };
  }

  #extractedAttributes(
    node: TextSnapshotNode,
    origin?: string,
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};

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
      } else if (typeof value === 'string') {
        if (value === '' && !this.#snapshot.verbose) {
          continue;
        }
        if (attr === 'url') {
          if (value.startsWith('data:')) {
            result[attr] = truncateUrl(value);
          } else if (
            !this.#snapshot.verbose &&
            origin &&
            value.startsWith(origin + '/') &&
            !value.startsWith(origin + '//')
          ) {
            result[attr] = value.slice(origin.length);
          } else {
            result[attr] = value;
          }
        } else {
          result[attr] = value;
        }
      } else if (typeof value === 'number') {
        result[attr] = value;
      }
    }
    return result;
  }
}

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
