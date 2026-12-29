// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {ParsedArguments} from '../config/mcp-options.js';
import type {ConsoleMessageType} from '../third_party/browser.js';
import {zod} from '../third_party/index.js';

import {ToolCategory} from './categories.js';
import {definePageTool, type PageToolFactory} from './ToolDefinition.js';
import {
  GET_CONSOLE_MESSAGE_TOOL_NAME,
  LIST_CONSOLE_MESSAGES_TOOL_NAME,
} from './toolNames.js';
type ConsoleResponseType = ConsoleMessageType | 'issue';

const FILTERABLE_MESSAGE_TYPES: [
  ConsoleResponseType,
  ...ConsoleResponseType[],
] = [
  'log',
  'debug',
  'info',
  'error',
  'warn',
  'dir',
  'dirxml',
  'table',
  'trace',
  'clear',
  'startGroup',
  'startGroupCollapsed',
  'endGroup',
  'assert',
  'profile',
  'profileEnd',
  'count',
  'timeEnd',
  'verbose',
  'issue',
];

export const listConsoleMessages: PageToolFactory = definePageTool(
  (cliArgs: ParsedArguments) => {
    return {
      name: LIST_CONSOLE_MESSAGES_TOOL_NAME,
      description: `List all console messages for the target page since the last navigation.${cliArgs.categoryExtensions ? ' This includes console messages originating from extensions content scripts.' : ''}`,
      annotations: {
        category: ToolCategory.DEBUGGING,
        readOnlyHint: true,
      },
      schema: {
        pageSize: zod
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            'Maximum number of messages to return. When omitted, returns all messages.',
          ),
        pageIdx: zod
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            'Page number to return (0-based). When omitted, returns the first page. Ignored unless pageSize is set.',
          ),
        types: zod
          .array(zod.enum(FILTERABLE_MESSAGE_TYPES))
          .optional()
          .describe(
            'Filter messages to only return messages of the specified resource types. When omitted or empty, returns all messages.',
          ),
        includePreservedMessages: zod
          .boolean()
          .default(false)
          .optional()
          .describe(
            `Set to true to return the preserved messages over the last ${cliArgs.maxNavigationSaved} navigations.`,
          ),
        includeStackTraces: zod
          .boolean()
          .default(false)
          .optional()
          .describe(
            'Set to true to include the stack trace for each message when available. Increases the response size.',
          ),
        sinceMsgId: zod
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            'Only return console messages with msgid greater than this value.',
          ),
        ...(cliArgs.categoryExtensions
          ? {
              serviceWorkerId: zod
                .string()
                .optional()
                .describe(
                  'Filter messages by the service worker ID shown by list_pages (sw-N).',
                ),
            }
          : {}),
      },
      blockedByDialog: false,
      concurrency: 'page',
      verifyFilesSchema: {},
      handler: async (request, response) => {
        response.setIncludeConsoleData(true, {
          pageSize: request.params.pageSize,
          pageIdx: request.params.pageIdx,
          types: request.params.types,
          includePreservedMessages: request.params.includePreservedMessages,
          includeStackTraces: request.params.includeStackTraces,
          sinceMsgId: request.params.sinceMsgId,
          serviceWorkerId: request.params.serviceWorkerId,
        });
      },
    };
  },
);

export const getConsoleMessage: PageToolFactory = definePageTool(
  (cliArgs: ParsedArguments) => ({
    name: GET_CONSOLE_MESSAGE_TOOL_NAME,
    description: `Gets a console message by its ID. You can get all messages by calling ${LIST_CONSOLE_MESSAGES_TOOL_NAME}.`,
    annotations: {
      category: ToolCategory.DEBUGGING,
      readOnlyHint: true,
    },
    schema: {
      msgid: zod
        .number()
        .describe(
          cliArgs.categoryExtensions
            ? 'The msgid of a console message from list_console_messages: for the page, or for the service worker when serviceWorkerId is set.'
            : 'The msgid of a console message on the page from the listed console messages',
        ),
      ...(cliArgs.categoryExtensions
        ? {
            serviceWorkerId: zod
              .string()
              .optional()
              .describe(
                'Get the message from the service worker with this ID shown by list_pages (sw-N) instead of the page. pageId is ignored when set. Stack traces are not available for service worker messages.',
              ),
          }
        : {}),
    },
    blockedByDialog: false,
    concurrency: 'page',
    verifyFilesSchema: {},
    handler: async (request, response) => {
      response.attachConsoleMessage(request.params.msgid, {
        serviceWorkerId: request.params.serviceWorkerId,
      });
    },
  }),
);
