// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {createVersionRegex} from './utils.ts';

type PathSegment = string | number;

// Matches one JSONPath segment at a time (sticky `/y` ensures no unparsed gaps):
//   1. Bare/dot property key: `foo` at start or `.foo` (group 1)
//   2. Single-quoted bracket key: `['chrome-devtools']` or `['']` (group 2)
//   3. Double-quoted bracket key: `["version"]` (group 3)
//   4. Non-negative array index: `[0]` (group 4)
const SEGMENT_REGEX = /(?:^|\.)([^.[\]]+)|\[(?:'([^']*)'|"([^"]*)"|(\d+))\]/y;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJsonPath(jsonPath: string): PathSegment[] {
  const input = jsonPath.trim().replace(/^\$(?:\.|(?=\[))/, '');
  if (!input || input === '$' || input.startsWith('.')) {
    throw new Error(`Invalid JSONPath '${jsonPath}'.`);
  }

  const segments: PathSegment[] = [];
  SEGMENT_REGEX.lastIndex = 0;

  while (SEGMENT_REGEX.lastIndex < input.length) {
    const match = SEGMENT_REGEX.exec(input);
    if (!match) {
      throw new Error(`Invalid JSONPath '${jsonPath}'.`);
    }
    const [, dotKey, singleKey, doubleKey, arrayIndex] = match;
    if (arrayIndex !== undefined) {
      segments.push(Number.parseInt(arrayIndex, 10));
    } else {
      segments.push(dotKey ?? singleKey ?? doubleKey);
    }
  }

  return segments;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function getSegment(
  target: unknown,
  segment: PathSegment,
  jsonPath: string,
  fileLabel: string,
): unknown {
  if (typeof segment === 'number') {
    if (!Array.isArray(target) || segment < 0 || segment >= target.length) {
      throw new Error(
        `Path '${jsonPath}' not found in ${fileLabel} at index [${segment}].`,
      );
    }
    return target[segment];
  }
  if (FORBIDDEN_KEYS.has(segment)) {
    throw new Error(
      `Forbidden property '${segment}' in JSONPath '${jsonPath}' for ${fileLabel}.`,
    );
  }
  if (!isRecord(target) || !Object.hasOwn(target, segment)) {
    throw new Error(
      `Path '${jsonPath}' not found in ${fileLabel} at key '${segment}'.`,
    );
  }
  return target[segment];
}

export function updateJsonAtPath(
  root: unknown,
  jsonPath: string,
  previousVersion: string,
  nextVersion: string,
  fileLabel: string,
): void {
  const segments = parseJsonPath(jsonPath);
  let parent: unknown = root;
  for (let i = 0; i < segments.length - 1; i++) {
    parent = getSegment(parent, segments[i], jsonPath, fileLabel);
  }

  const lastSegment = segments[segments.length - 1];
  const existingValue = getSegment(parent, lastSegment, jsonPath, fileLabel);
  if (typeof existingValue !== 'string') {
    throw new Error(
      `Expected string at '${jsonPath}' in ${fileLabel}, got ${typeof existingValue}.`,
    );
  }

  const updatedValue = existingValue.replace(
    createVersionRegex(previousVersion),
    nextVersion,
  );
  if (updatedValue === existingValue) {
    throw new Error(
      `Expected '${jsonPath}' in ${fileLabel} to contain version '${previousVersion}', got '${existingValue}'.`,
    );
  }

  if (typeof lastSegment === 'number' && Array.isArray(parent)) {
    parent[lastSegment] = updatedValue;
  } else if (typeof lastSegment === 'string' && isRecord(parent)) {
    parent[lastSegment] = updatedValue;
  }
}
