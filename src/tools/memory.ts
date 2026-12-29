// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {
  DEFAULT_MAX_NODE_IDS,
  HEAP_SNAPSHOT_MAX_NAME_LENGTH,
} from '../formatters/constants.js';
import {zod} from '../third_party/index.js';
import {byteSizeRangeSchema} from '../utils/bytes.js';

import {ToolCategory} from './categories.js';
import {
  defineBrowserlessTool,
  definePageTool,
  type BrowserlessToolFactory,
  type PageToolFactory,
} from './ToolDefinition.js';

const HEAP_SNAPSHOT_FILTERS: readonly [string, ...string[]] = [
  'objectsRetainedByDetachedDomNodes',
  'objectsRetainedByConsole',
  'objectsRetainedByEventHandlers',
  'objectsRetainedByContexts',
  'sharedNativeContext',
  'noNativeContext',
  'attributedToSpecificNativeContext',
];

const maxNameLengthSchema = zod
  .number()
  .int()
  .min(1)
  .optional()
  .describe(
    `Maximum length of names before truncation. Defaults to ${HEAP_SNAPSHOT_MAX_NAME_LENGTH}.`,
  );

const DEFAULT_HEAP_SNAPSHOT_PAGE_SIZE = 50;

const pageIdxSchema = zod
  .number()
  .int()
  .nonnegative()
  .default(0)
  .describe('The zero-based page index. Defaults to 0 (the first page).');

const pageSizeSchema = zod
  .number()
  .int()
  .positive()
  .default(DEFAULT_HEAP_SNAPSHOT_PAGE_SIZE)
  .describe(
    `The maximum number of items to return per page. Defaults to ${DEFAULT_HEAP_SNAPSHOT_PAGE_SIZE}.`,
  );

export const takeHeapSnapshot: PageToolFactory = definePageTool(() => ({
  name: 'take_heapsnapshot',
  description: `Capture a heap snapshot of the target page. Use to analyze the memory distribution of JavaScript objects and debug memory leaks.`,
  annotations: {
    category: ToolCategory.MEMORY,
    readOnlyHint: false,
  },
  schema: {
    filePath: zod
      .string()
      .describe('A path to a .heapsnapshot file to save the heapsnapshot to.'),
  },
  blockedByDialog: true,
  concurrency: 'exclusive',
  verifyFilesSchema: {
    filePath: true,
  },
  handler: async (request, response, context) => {
    const page = request.page;
    const snapshotPath = await context.ensureExtension(
      request.params.filePath,
      '.heapsnapshot',
    );

    await page.pptrPage.captureHeapSnapshot({
      path: snapshotPath,
    });

    response.appendResponseLine(`Heap snapshot saved to ${snapshotPath}`);
  },
}));

export const getMemoryMetrics: PageToolFactory = definePageTool(() => ({
  name: 'get_memory_metrics',
  description:
    'Return lightweight JS heap and DOM memory metrics for the target page via CDP Performance.getMetrics, optionally forcing garbage collection first.',
  annotations: {
    category: ToolCategory.MEMORY,
    readOnlyHint: true,
  },
  schema: {
    collectGarbage: zod
      .boolean()
      .optional()
      .describe(
        'If true, trigger V8 garbage collection (HeapProfiler.collectGarbage) before reading metrics. Default is false.',
      ),
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const metrics = await request.page.getMemoryMetrics({
      collectGarbage: request.params.collectGarbage,
    });
    response.attachMemoryMetrics(metrics);
  },
}));

export const getHeapSnapshotSummary: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_summary',
    description:
      'Loads and caches a memory heapsnapshot and returns snapshot summary stats, including native contexts and their sizes, and retained by context summary.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      maxNameLength: maxNameLengthSchema,
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      const stats = await context.getHeapSnapshotStats(request.params.filePath);
      const staticData = await context.getHeapSnapshotStaticData(
        request.params.filePath,
      );
      const nativeContextSizes =
        await context.getHeapSnapshotNativeContextSizes(
          request.params.filePath,
        );
      const retainedByContextSummary =
        await context.getHeapSnapshotRetainedByContextSummary(
          request.params.filePath,
        );

      response.setHeapSnapshotStats(
        stats,
        staticData,
        nativeContextSizes,
        retainedByContextSummary,
        {
          maxNameLength: request.params.maxNameLength,
        },
      );
    },
  }));

export const getHeapSnapshotDetails: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_details',
    description:
      'Loads and caches a memory heapsnapshot and returns all available information including statistics, static data, and aggregated node information. Supports pagination for aggregates.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      filterName: zod
        .enum(HEAP_SNAPSHOT_FILTERS)
        .optional()
        .describe('An optional filter to apply to the aggregates.'),
      objectId: zod
        .number()
        .optional()
        .describe(
          'The object ID (nodeId) of the specific native context to filter by when filterName is attributedToSpecificNativeContext.',
        ),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      const aggregates = await context.getHeapSnapshotAggregates(
        request.params.filePath,
        request.params.filterName,
        request.params.objectId,
      );

      response.setHeapSnapshotAggregates(aggregates, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const getHeapSnapshotClassNodes: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_class_nodes',
    description:
      'Loads and caches a memory heapsnapshot and returns instances of a specific class with their IDs.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      id: zod.number().describe('The ID for the class, obtained from details.'),
      filterName: zod
        .enum(HEAP_SNAPSHOT_FILTERS)
        .optional()
        .describe('An optional filter to apply to the nodes.'),
      objectId: zod
        .number()
        .optional()
        .describe(
          'The object ID (nodeId) of the specific native context to filter by when filterName is attributedToSpecificNativeContext.',
        ),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    handler: async (request, response, context) => {
      const nodes = await context.getHeapSnapshotNodesById(
        request.params.filePath,
        request.params.id,
        request.params.filterName,
        request.params.objectId,
      );

      response.setHeapSnapshotNodes(nodes, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const getHeapSnapshotRetainers: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_retainers',
    description:
      'Loads and caches a memory heapsnapshot and returns retainers for a specific node ID.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      nodeId: zod.number().describe('The node ID to get retainers for.'),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    handler: async (request, response, context) => {
      const retainers = await context.getHeapSnapshotRetainers(
        request.params.filePath,
        request.params.nodeId,
      );

      response.setHeapSnapshotNodes(retainers, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const closeHeapSnapshot: BrowserlessToolFactory = defineBrowserlessTool(
  () => ({
    name: 'close_heapsnapshot',
    description:
      'Closes a previously loaded and cached memory heapsnapshot, freeing its memory.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: false,
      conditions: ['memoryDebugging'],
    },
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to the .heapsnapshot file to close.'),
    },
    blockedByDialog: false,
    handler: async (request, response, context) => {
      const closed = await context.closeHeapSnapshot(request.params.filePath);
      if (!closed) {
        throw new Error(
          `Failed to close heap snapshot: ${request.params.filePath} was not loaded.`,
        );
      }
      response.appendResponseLine(
        `Closed heap snapshot: ${request.params.filePath}`,
      );
    },
  }),
);

export const getHeapSnapshotRetainingPaths: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_retaining_paths',
    description:
      'Loads and caches a memory heapsnapshot and returns retaining paths for a specific node ID. This helps to understand why a node is not being garbage collected.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    verifyFilesSchema: {
      filePath: true,
    },
    blockedByDialog: false,
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      nodeId: zod.number().describe('The node ID to get retaining paths for.'),
      maxDepth: zod
        .number()
        .optional()
        .describe('The maximum depth to search for retaining paths.'),
      maxNodes: zod
        .number()
        .optional()
        .describe('The maximum number of nodes to return.'),
      maxSiblings: zod
        .number()
        .optional()
        .describe('The maximum number of siblings to return.'),
      maxNameLength: maxNameLengthSchema,
    },
    handler: async (request, response, context) => {
      const retainingPaths = await context.getHeapSnapshotRetainingPaths(
        request.params.filePath,
        request.params.nodeId,
        request.params.maxDepth,
        request.params.maxNodes,
        request.params.maxSiblings,
      );

      response.setHeapSnapshotRetainingPaths(retainingPaths, {
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const getHeapSnapshotEdges: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_edges',
    description:
      'Loads and caches a memory heapsnapshot and returns outgoing edges (references) for a specific node ID.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      nodeId: zod.number().describe('The node ID to get outgoing edges for.'),
      sortBy: zod
        .enum(['retainedSize', 'selfSize', 'name'])
        .optional()
        .describe('Sort order for edges. Default is retainedSize.'),
      retainedSize: byteSizeRangeSchema(
        'Inclusive retained size range (e.g. "1MB-2MB", "-1MB", or "1MB-") for target nodes. A single value is treated as a minimum. Currently, only the lower bound is applied.',
      ).optional(),
      excludePrimitives: zod
        .boolean()
        .optional()
        .describe(
          'Whether to exclude primitive target nodes. Default is true.',
        ),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    handler: async (request, response, context) => {
      const edges = await context.getHeapSnapshotEdges(
        request.params.filePath,
        request.params.nodeId,
        {
          sortBy: request.params.sortBy ?? 'retainedSize',
          // DevTools currently only supports a lower retained-size bound here.
          minRetainedSize: request.params.retainedSize?.min,
          excludePrimitives: request.params.excludePrimitives ?? true,
        },
      );

      response.setHeapSnapshotNodes(edges, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const getHeapSnapshotDominators: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_dominators',
    description:
      'Loads and caches a memory heapsnapshot and returns the dominator chain for a specific node ID. This helps to identify which objects are keeping the target node alive.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      nodeId: zod
        .number()
        .describe('The node ID to get the dominator chain for.'),
      maxNameLength: maxNameLengthSchema,
    },
    handler: async (request, response, context) => {
      const dominators = await context.getHeapSnapshotDominators(
        request.params.filePath,
        request.params.nodeId,
      );

      response.setHeapSnapshotDominators(dominators, {
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const compareHeapSnapshots: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'compare_heapsnapshots',
    description:
      'Loads and caches two memory heapsnapshots and returns the comparison. If classIndex is provided, returns detailed diff for that class, otherwise returns summary diff.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    verifyFilesSchema: {
      baseFilePath: true,
      currentFilePath: true,
    },
    schema: {
      baseFilePath: zod
        .string()
        .describe('A path to the base .heapsnapshot file (earlier snapshot).'),
      currentFilePath: zod
        .string()
        .describe('A path to the current .heapsnapshot file (later snapshot).'),
      classIndex: zod
        .number()
        .optional()
        .describe(
          'Optional 0-based index of the class in the summary list to filter results, showing individual objects.',
        ),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    blockedByDialog: false,
    handler: async (request, response, context) => {
      if (request.params.classIndex !== undefined) {
        const classDiffResult = await context.getHeapSnapshotDetailedClassDiff(
          request.params.baseFilePath,
          request.params.currentFilePath,
          request.params.classIndex,
        );
        response.setHeapSnapshotDetailedClassDiff(classDiffResult, {
          pageIdx: request.params.pageIdx,
          pageSize: request.params.pageSize,
          maxNameLength: request.params.maxNameLength,
        });
      } else {
        const diff = await context.getHeapSnapshotClassDiffs(
          request.params.baseFilePath,
          request.params.currentFilePath,
        );
        response.setHeapSnapshotClassDiffs(diff, {
          pageIdx: request.params.pageIdx,
          pageSize: request.params.pageSize,
          maxNameLength: request.params.maxNameLength,
        });
      }
    },
  }));

export const getHeapSnapshotDuplicateStrings: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_duplicate_strings',
    description:
      'Loads and caches a memory heapsnapshot and returns duplicate strings grouped by their value.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      maxNodeIds: zod
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          `Maximum node IDs per group. Defaults to ${DEFAULT_MAX_NODE_IDS}. Set to the group count to include all IDs.`,
        ),
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
      maxNameLength: maxNameLengthSchema,
    },
    handler: async (request, response, context) => {
      const duplicateStrings = await context.getHeapSnapshotDuplicateStrings(
        request.params.filePath,
      );

      response.setHeapSnapshotDuplicateStrings(duplicateStrings, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
        maxNodeIds: request.params.maxNodeIds,
      });
    },
  }));

export const getHeapSnapshotObjectDetails: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'get_heapsnapshot_object_details',
    description:
      'Loads and caches a memory heapsnapshot and returns detailed information about a specific object by its node ID, including size, type, distance, and DOM detachedness.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      nodeId: zod.number().describe('The node ID to get object details for.'),
      maxNameLength: maxNameLengthSchema,
    },
    handler: async (request, response, context) => {
      const objectInfo = await context.getHeapSnapshotObjectDetails(
        request.params.filePath,
        request.params.nodeId,
      );

      response.setHeapSnapshotObjectDetails(objectInfo, {
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const queryHeapSnapshotObjects: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'query_heapsnapshot_objects',
    description:
      'Loads and caches a memory heapsnapshot and queries objects matching specific filters (className, propertyName, nodeType, retainedSize, selfSize, isDetached, sortBy).',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {filePath: true},
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      className: zod
        .string()
        .optional()
        .describe(
          'Optional case-insensitive regex matching object class name. Escape special characters to match them literally.',
        ),
      propertyName: zod
        .string()
        .optional()
        .describe(
          'Optional case-insensitive regex matching property names of outgoing reference edges. Escape special characters to match them literally.',
        ),
      nodeType: zod
        .string()
        .optional()
        .describe(
          'Optional V8 node type filter (e.g. object, closure, string, array, code).',
        ),
      retainedSize: byteSizeRangeSchema(
        'Inclusive retained size range (e.g. "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.',
      ).optional(),
      selfSize: byteSizeRangeSchema(
        'Inclusive self size range (e.g. "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.',
      ).optional(),
      isDetached: zod
        .boolean()
        .optional()
        .describe('Whether to filter for detached DOM nodes.'),
      sortBy: zod
        .enum(['retainedSize', 'selfSize', 'id'])
        .optional()
        .describe('Sort order for results. Default is retainedSize.'),
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
      maxNameLength: maxNameLengthSchema,
    },
    handler: async (request, response, context) => {
      const range = await context.queryHeapSnapshotObjects(
        request.params.filePath,
        {
          className: request.params.className,
          propertyName: request.params.propertyName,
          nodeType: request.params.nodeType,
          minRetainedSize: request.params.retainedSize?.min,
          maxRetainedSize: request.params.retainedSize?.max,
          minSelfSize: request.params.selfSize?.min,
          maxSelfSize: request.params.selfSize?.max,
          isDetached: request.params.isDetached,
          sortBy: request.params.sortBy,
        },
      );

      response.setHeapSnapshotNodes(range, {
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
        maxNameLength: request.params.maxNameLength,
      });
    },
  }));

export const analyzeHeapSnapshotContexts: BrowserlessToolFactory =
  defineBrowserlessTool(() => ({
    name: 'analyze_heapsnapshot_contexts',
    description:
      'Loads and caches a memory heapsnapshot to identify and rank closure contexts holding dead captured fields—variables no remaining live closure can read. Scopes are ranked globally by the retained size of these dead values to provide a prioritizing heuristic, rather than an exact measure of reclaimable bytes.',
    annotations: {
      category: ToolCategory.MEMORY,
      readOnlyHint: true,
      conditions: ['memoryDebugging'],
    },
    blockedByDialog: false,
    verifyFilesSchema: {
      filePath: true,
    },
    schema: {
      filePath: zod
        .string()
        .describe('A path to a .heapsnapshot file to read.'),
      retainedSize: byteSizeRangeSchema(
        'Inclusive range for the dead-field score of a context (e.g. "10KB", "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.',
      ).optional(),
      scopeInfoNodeId: zod
        .number()
        .int()
        .optional()
        .describe(
          'Only return contexts declared by the scope with this ScopeInfo node id, as reported in the scope header of a previous call.',
        ),
      maxNameLength: maxNameLengthSchema,
      pageIdx: pageIdxSchema,
      pageSize: pageSizeSchema,
    },
    handler: async (request, response, context) => {
      const analysis = await context.analyzeHeapSnapshotContexts(
        request.params.filePath,
      );

      response.setHeapSnapshotContextAnalysis(analysis, {
        retainedSize: request.params.retainedSize,
        scopeInfoNodeId: request.params.scopeInfoNodeId,
        maxNameLength: request.params.maxNameLength,
        pageIdx: request.params.pageIdx,
        pageSize: request.params.pageSize,
      });
    },
  }));
