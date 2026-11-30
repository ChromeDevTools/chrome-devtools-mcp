/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {McpResponse} from '../../src/McpResponse.js';
import {
  actionOutputSchema,
  buildStrictRuntimeOutputSchema,
  cssStylesOutputSchema,
  getConsoleMessageOutputSchema,
  getNetworkRequestOutputSchema,
  listConsoleMessagesOutputSchema,
  listNetworkRequestsOutputSchema,
  takeSnapshotOutputSchema,
} from '../../src/tools/outputSchemas.js';
import {createTools} from '../../src/tools/tools.js';
import {
  createMockMcpContext,
  createMockMcpPage,
  createMockParsedArguments,
  createMockServerConfig,
} from '../mocks.js';

const EXPECTED_TYPED_TOOLS = [
  'click',
  'click_at',
  'drag',
  'execute_3p_developer_tool',
  'execute_webmcp_tool',
  'fill',
  'fill_form',
  'get_console_message',
  'get_css_styles',
  'get_network_request',
  'hover',
  'list_3p_developer_tools',
  'list_console_messages',
  'list_network_requests',
  'list_webmcp_tools',
  'press_key',
  'take_screenshot',
  'take_snapshot',
  'type_text',
  'wait_for',
] as const;

describe('outputSchemas', () => {
  it('declares lazy outputSchema factories on all core structured tools', () => {
    const tools = createTools(
      createMockParsedArguments({
        experimentalVision: true,
        categoryExperimentalWebmcp: true,
        categoryExperimentalThirdParty: true,
      }),
    );
    const byName = new Map(tools.map(tool => [tool.name, tool]));

    for (const name of EXPECTED_TYPED_TOOLS) {
      const tool = byName.get(name);
      assert.ok(tool, `Expected tool "${name}" to exist`);
      assert.ok(
        tool.outputSchema,
        `Expected "${name}" to define a lazy outputSchema factory`,
      );
      const shape = tool.outputSchema();
      assert.ok(
        Object.keys(shape).length > 0,
        `Expected "${name}" outputSchema to define at least one field`,
      );
    }
  });

  it('emits empty consoleMessages and networkRequests arrays in McpResponse structuredContent and validates strictly', async () => {
    const page = createMockMcpPage();
    page.getConsoleData.returns([]);
    page.getNetworkRequests.returns([]);
    const context = createMockMcpContext({selectedPage: page});

    const consoleResponse = new McpResponse(createMockServerConfig());
    consoleResponse.setPage(page);
    consoleResponse.setIncludeConsoleData(true);
    const consoleResult = await consoleResponse.handle(context);

    const parsedConsole = buildStrictRuntimeOutputSchema(
      listConsoleMessagesOutputSchema(),
    ).safeParse(consoleResult.structuredContent);
    assert.strictEqual(parsedConsole.success, true);
    assert.deepStrictEqual(parsedConsole.data?.consoleMessages, []);

    const networkResponse = new McpResponse(createMockServerConfig());
    networkResponse.setPage(page);
    networkResponse.setIncludeNetworkRequests(true);
    const networkResult = await networkResponse.handle(context);

    const parsedNetwork = buildStrictRuntimeOutputSchema(
      listNetworkRequestsOutputSchema(),
    ).safeParse(networkResult.structuredContent);
    assert.strictEqual(parsedNetwork.success, true);
    assert.deepStrictEqual(parsedNetwork.data?.networkRequests, []);
  });

  it('validates action waitFor fields (dialogHandled, navigatedToUrl) and rejects undeclared fields', async () => {
    const page = createMockMcpPage();
    const context = createMockMcpContext({selectedPage: page});

    const response = new McpResponse(createMockServerConfig());
    response.setPage(page);
    response.appendResponseLine('Successfully clicked on the element');
    response.attachWaitForResult({
      navigatedToUrl: 'https://example.com/next',
      dialogHandled: true,
    });

    const result = await response.handle(context);
    const strictAction = buildStrictRuntimeOutputSchema(actionOutputSchema());
    const parsed = strictAction.safeParse(result.structuredContent);
    assert.strictEqual(parsed.success, true);
    assert.strictEqual(parsed.data?.dialogHandled, true);
    assert.strictEqual(parsed.data?.navigatedToUrl, 'https://example.com/next');

    assert.strictEqual(
      strictAction.safeParse({
        ...result.structuredContent,
        unexpectedField: true,
      }).success,
      false,
    );
  });

  it('validates CSS computed + matched rules, console/network details, and rejects invalid snapshot attributes', () => {
    assert.strictEqual(
      buildStrictRuntimeOutputSchema(cssStylesOutputSchema()).safeParse({
        matchedStyles: {
          element: {uid: '1_4', selector: 'button.primary'},
          rules: [
            {
              type: 'computed',
              properties: {display: 'inline-flex', color: 'rgb(0, 0, 0)'},
            },
            {
              type: 'matched',
              selector: '.primary',
              source: 'app.css:10',
              properties: [
                {
                  name: 'color',
                  value: 'var(--brand)',
                  resolvedValue: '#000',
                  status: 'active',
                },
              ],
            },
          ],
        },
      }).success,
      true,
    );

    assert.strictEqual(
      buildStrictRuntimeOutputSchema(getConsoleMessageOutputSchema()).safeParse(
        {
          consoleMessage: {
            id: 1,
            type: 'error',
            text: 'Uncaught ReferenceError',
            argsCount: 1,
            args: ['ReferenceError: x is not defined'],
          },
        },
      ).success,
      true,
    );

    assert.strictEqual(
      buildStrictRuntimeOutputSchema(getNetworkRequestOutputSchema()).safeParse(
        {
          networkRequest: {
            requestId: 3,
            method: 'GET',
            url: 'https://example.com/api',
            status: '200',
            requestHeaders: {accept: 'application/json'},
            responseHeaders: {'content-type': 'application/json'},
            responseBody: '{"ok":true}',
          },
        },
      ).success,
      true,
    );

    const strictSnapshot = buildStrictRuntimeOutputSchema(
      takeSnapshotOutputSchema(),
    );
    assert.strictEqual(
      strictSnapshot.safeParse({
        snapshot: {
          id: '1_0',
          role: 'RootWebArea',
          name: 'Example',
          children: [{id: '1_1', role: 'button', name: 'Go', disabled: false}],
        },
      }).success,
      true,
    );
    assert.strictEqual(
      strictSnapshot.safeParse({
        snapshot: {
          id: '1_0',
          role: 'RootWebArea',
          badObjectAttr: {nested: true},
        },
      }).success,
      false,
    );
  });
});
