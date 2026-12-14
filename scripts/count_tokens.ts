// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {GoogleGenAI} from '@google/genai';
import {readFileSync} from 'node:fs';
import {parseArgs} from 'node:util';

// Keep v1beta so preview and -latest models passed via --model work on v3.
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
});

const {values, positionals} = parseArgs({
  options: {
    model: {
      type: 'string',
      default: 'gemini-2.5-flash',
    },
    file: {
      type: 'string',
      short: 'f',
    },
  },
  allowPositionals: true,
});

let contents = positionals[0];

if (values.file) {
  contents = readFileSync(values.file, 'utf8');
}

if (!contents) {
  console.error('Usage: npm run count-tokens -- [-f <file>] [<text>]');
  process.exit(1);
}

const response = await ai.models.countTokens({
  model: values.model,
  contents,
});
console.log(`Input: ${values.file || positionals[0]}`);
console.log(`Tokens: ${response.totalTokens}`);
