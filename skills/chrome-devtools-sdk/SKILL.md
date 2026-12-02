---
name: chrome-devtools-sdk
description: Use this skill to write Node.js or TypeScript scripts using the `chrome-devtools-mcp/sdk` programmatic client, either standalone or attached alongside Playwright or Puppeteer.
---

Drive or inspect Chrome directly from Node.js/TypeScript via `chrome-devtools-mcp/sdk` without spawning an MCP server over stdio.

## Workflow

1. **Batch in one script**: Write a single ESM script (for example `verify.mjs`) and run `node verify.mjs`. Combine navigation, interactions, and `list -> filter -> inspect` loops in one script and print compact JSON.
2. **Use this reference and exported types**: Do not browse `node_modules/chrome-devtools-mcp` internals; the core API below covers day-to-day automation and DevTools inspection.
3. **Always close cleanly**: Wrap calls in `try { ... } finally { await cd4a.close(); }` or use `await using cd4a = await attachDevTools(...)` so standalone browsers exit and attached sessions disconnect cleanly.

## Quick Start

### Standalone (SDK launches Chrome)

```js
import {attachDevTools, findUid} from 'chrome-devtools-mcp/sdk';

const cd4a = await attachDevTools({
  isolated: true,
  headless: true,
  // executablePath: '/path/to/chrome', // or channel: 'canary' | 'stable'
});
try {
  await cd4a.navigate_page({url: 'http://127.0.0.1:3000'});
  const snap = await cd4a.take_snapshot();
  const submitUid = findUid(snap, {role: 'button', name: /submit/i});
  if (submitUid) {
    await cd4a.click({uid: submitUid});
  }
  const {networkRequests} = await cd4a.list_network_requests();
  const {consoleMessages} = await cd4a.list_console_messages();
  console.log(JSON.stringify({networkRequests, consoleMessages}));
} finally {
  await cd4a.close();
}
```

### Alongside Playwright (or Puppeteer)

Launch Chrome with `--remote-debugging-port=<port>` and pass `browserUrl` to `attachDevTools`. Attaching preserves the caller's viewport (`defaultViewport: null`), auto-arms network and console collectors on existing and newly created pages, and disconnects on `cd4a.close()` without closing the browser.

```js
import {chromium} from 'playwright';
import {attachDevTools} from 'chrome-devtools-mcp/sdk';

const port = 9222;
const browser = await chromium.launch({
  headless: true,
  args: [`--remote-debugging-port=${port}`],
});
const context = await browser.newContext({
  viewport: {width: 1280, height: 800},
});
const page = await context.newPage();
const cd4a = await attachDevTools({browserUrl: `http://127.0.0.1:${port}`});
try {
  await page.goto('http://127.0.0.1:3000', {waitUntil: 'load'});

  const {networkRequests} = await cd4a.list_network_requests();
  const failed = networkRequests.filter(r => !String(r.status).startsWith('2'));
  const details = await Promise.all(
    failed
      .filter(r => r.requestId != null)
      .map(r => cd4a.get_network_request({reqid: Number(r.requestId)})),
  );
  const {consoleMessages} = await cd4a.list_console_messages();
  console.log(
    JSON.stringify({
      failed: details.map(d => d.networkRequest),
      consoleMessages,
    }),
  );
} finally {
  await cd4a.close();
  await browser.close();
}
```

## Core API Reference

Every method on `cd4a` is async, returns `{...structuredContent, text}`, and throws an `Error` if the underlying tool fails.

- **Page targeting**: `pageId` is automatically supplied for page-scoped methods and `evaluate_script` (and refreshed automatically if the active tab closes). Pass `pageId` explicitly when working across multiple tabs, or `serviceWorkerId` when targeting an extension service worker.
- **Pages**:
  - `list_pages()` -> `{pages: PageSummary[], text}`
  - `new_page({url, background?, isolatedContext?})` -> `{pages?, text}`
  - `select_page({pageId, bringToFront?})` -> `{pages?, text}`
  - `navigate_page({url?, type?: 'url' | 'back' | 'forward' | 'reload', ignoreCache?})`
  - `close_page({pageId})`
- **Snapshots & interaction**:
  - `take_snapshot({verbose?, filePath?})` -> `{snapshot?, snapshotFilePath?, text}`
  - `findUid(snap, matcher)` -> `string | null` (accepts a snapshot result or `SnapshotNode`; `matcher` can be a substring, `RegExp`, `{role?, name?}`, or `(node) => boolean`)
  - `click({uid, dblClick?, includeSnapshot?})`
  - `fill({uid, value, includeSnapshot?})` (for `<select>`, pass the visible `<option>` label text)
  - `fill_form({elements: [{uid, value}], includeSnapshot?})`
  - `press_key({key, includeSnapshot?})`, `type_text({text, submitKey?})`
  - `wait_for({text: [str], timeout?, visible?})`
- **Viewport & screenshots**:
  - `resize_page({width, height})`, `emulate({viewport?, networkConditions?, colorScheme?, ...})`
  - `take_screenshot({filePath?, fullPage?, uid?, format?})` -> `{images?: [{data, mimeType}], text}` (`images` contains base64 payloads when `filePath` is omitted)
- **Script & CSS cascade**:
  - `evaluate_script({function: '() => ...', args?, waitForStableDom?})` -> `{result?, text}` (`result` is the parsed JSON value returned by the function)
  - `get_css_styles({uid, computedProperties?})` -> `{matchedStyles?: {element, rules}, pagination?, text}` (computed styles + matched authored rules and stylesheet sources)
- **Network & console (scoped to the latest navigation unless `includePreserved*` is `true`)**:
  - `list_network_requests({resourceTypes?, includePreservedRequests?, pageSize?, pageIdx?})` -> `{networkRequests: NetworkRequestSummary[], pagination?, text}`
  - `get_network_request({reqid?, requestFilePath?, responseFilePath?})` -> `{networkRequest?: NetworkRequestDetail, text}`
  - `list_console_messages({types?, includePreservedMessages?, includeStackTraces?})` -> `{consoleMessages: ConsoleMessageSummary[], pagination?, text}` (includes `type: 'issue'` for DevTools Issues)
  - `get_console_message({msgid})` -> `{consoleMessage?: ConsoleMessageDetail, text}`
- **Traces, audits & escape hatch**:
  - `performance_start_trace` / `performance_stop_trace` / `performance_analyze_insight`, `lighthouse_audit`, `screencast_start` / `screencast_stop`, `take_heapsnapshot`
  - `callTool(name, args)` invokes any registered tool dynamically by name.

## Common Gotchas

- **Attach order for guaranteed first-request capture**: Create your initial Playwright/Puppeteer page before calling `attachDevTools({browserUrl})` (or call `await cd4a.list_pages()` after opening a new tab and before navigating) so collectors finish attaching before fast localhost document requests fire.
- **Zero open pages on attach**: When launching headless Chrome externally (e.g. `chromium.launch()`), create a page (`browser.newPage()` or `cd4a.new_page({url})`) before calling page-scoped tools like `navigate_page` or `take_snapshot`.
- **Navigation resets collectors by default**: `list_network_requests()` and `list_console_messages()` return entries since the most recent navigation unless `includePreservedRequests: true` / `includePreservedMessages: true` is set.
- **Full TypeScript definitions**: Exported from `chrome-devtools-mcp/sdk` (`DevToolsClient`, `AttachDevToolsOptions`, `SnapshotNode`, `MatchedCssStyles`, `NetworkRequestDetail`, `ConsoleMessageDetail`, `ImageData`).
