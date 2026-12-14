// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {McpContext} from './McpContext.js';
import {McpResponse} from './McpResponse.js';
import type {TextContent, ImageContent} from './third_party/index.js';

export class SlimMcpResponse extends McpResponse {
  override async handle(_context: McpContext): Promise<{
    content: Array<TextContent | ImageContent>;
    structuredContent: object;
  }> {
    const error = this.error;
    const responseText = error
      ? [...this.responseLines, `Error: ${error.message}`].join('\n')
      : this.responseLines.join('\n');
    const text: TextContent = {
      type: 'text',
      text: responseText,
    };
    return {
      content: [text],
      structuredContent: text,
    };
  }
}
