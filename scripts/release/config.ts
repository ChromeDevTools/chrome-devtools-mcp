// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from 'node:fs/promises';
import path from 'node:path';

import {z} from 'zod';

import type {ExtraFileConfig} from './types.ts';

export const CONFIG_FILE = 'release-please-config.json';

const RelativePathSchema = z
  .string()
  .min(1)
  .refine(value => !path.isAbsolute(value), 'Path must be relative.');

const ExtraFileSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('generic'), path: RelativePathSchema}),
  z.object({
    type: z.literal('json'),
    path: RelativePathSchema,
    jsonpath: z.string(),
  }),
]);

const ConfigSchema = z.object({
  packages: z.object({
    '.': z.object({
      'extra-files': z.array(ExtraFileSchema).default([]),
    }),
  }),
});

export async function readExtraFilesConfig(
  filePath: string,
): Promise<ExtraFileConfig[]> {
  const raw: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
  return ConfigSchema.parse(raw).packages['.']['extra-files'];
}
