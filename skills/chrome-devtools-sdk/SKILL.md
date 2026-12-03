---
name: chrome-devtools-sdk
description: Use this skill to write Node.js or TypeScript scripts using the `chrome-devtools-mcp/sdk` programmatic client, either standalone or attached alongside Playwright or Puppeteer.
---

Drive or inspect Chrome directly from Node.js/TypeScript via `chrome-devtools-mcp/sdk` without spawning an MCP server over stdio.

## Workflow Rules

1. **One script, iterate in place**: Write ONE ESM script (`run.mjs`) and run `node run.mjs`. Combine navigation, interactions, and `list -> filter -> inspect` loops inside that single script. If you need to adjust or add steps, edit and rerun `run.mjs` directly - do NOT create multiple scratch scripts (`probe.mjs`, `test2.mjs`, etc.).
2. **Do not probe the workspace or `node_modules`**: Do NOT run `ls`, `git`, `cat package.json`, `which`, or inspect `node_modules/` or `/tmp`. Assume `chrome-devtools-mcp/sdk` (and `playwright`/`puppeteer` when used) are installed and ready to import; this skill covers the full API needed.
3. **Filter in JS and close cleanly**: Filter network, console, and CSS data inside `run.mjs` and print compact JSON (never dump raw HTML, full verbose snapshots, or giant unfiltered lists to stdout). Always wrap in `try { ... } finally { await cd4a.close(); }` or `await using cd4a = await attachDevTools(...)`.

## Quick Start

### Alongside Playwright (or Puppeteer) - Companion Mode

**Do NOT mix browser actuation APIs.** When Playwright or Puppeteer owns the browser:

- Keep **all browser actuation and DOM interactions** in Playwright/Puppeteer: `page.goto(..., {waitUntil: 'load'})`, `page.click`, `page.fill`, `page.selectOption`, `page.setViewportSize`, `page.locator`, `page.waitFor*`, `page.evaluate`, and `context.addCookies` / `storageState`.
- Use `cd4a` **strictly for DevTools inspection**: network request/response headers & bodies (`list_network_requests`, `get_network_request`), console messages & DevTools Issues (`list_console_messages`, `get_console_message`), authored CSS cascade rules (`take_snapshot` + `findUid` only to resolve the element `uid`, then `get_css_styles`), performance traces, Lighthouse audits, heap snapshots, and screenshots.
- **Never** call `cd4a.navigate_page`, `cd4a.click`, `cd4a.fill`, `cd4a.fill_form`, `cd4a.press_key`, `cd4a.type_text`, or `cd4a.resize_page` when Playwright or Puppeteer is driving the page.

Launch Chrome with `--remote-debugging-port=<port>`, open your page **before** attaching, and pass `browserUrl` to `attachDevTools`. Attaching preserves the caller's viewport (`defaultViewport: null`), auto-arms collectors, and disconnects on `cd4a.close()` without closing the browser.

```js
import {chromium} from 'playwright';
import {attachDevTools, findUid} from 'chrome-devtools-mcp/sdk';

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
  // Playwright owns all navigation, clicks, form fills, waits, and DOM queries
  await page.goto('http://127.0.0.1:3000', {waitUntil: 'load'});
  await page.fill('#email', 'ada@example.com');
  await page.click('#submit');

  // CD4A owns DevTools-only inspection (network bodies, Issues, CSS cascade, traces)
  const {networkRequests} = await cd4a.list_network_requests();
  const failed = networkRequests.filter(r => !String(r.status).startsWith('2'));
  const details = await Promise.all(
    failed
      .filter(r => r.requestId != null)
      .map(r => cd4a.get_network_request({reqid: Number(r.requestId)})),
  );
  const {consoleMessages} = await cd4a.list_console_messages();

  // Optional CSS cascade check: only use take_snapshot + findUid to get the uid
  const snap = await cd4a.take_snapshot();
  const btnUid = findUid(snap, {role: 'button', name: /pay now/i});
  const css = btnUid ? await cd4a.get_css_styles({uid: btnUid}) : null;

  console.log(
    JSON.stringify({
      failed: details.map(d => d.networkRequest),
      consoleMessages,
      cssRules: css?.matchedStyles?.rules?.filter(r => r.type === 'matched'),
    }),
  );
} finally {
  await cd4a.close();
  await browser.close();
}
```

### Standalone (SDK launches & drives Chrome)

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

## Core API Reference

Every method on `cd4a` is async, returns `{...structuredContent, text}`, and throws an `Error` if the underlying tool fails. `pageId` is automatically supplied for page-scoped methods and `evaluate_script` (and refreshed automatically if the active tab closes).

### DevTools Inspection (Standalone & Alongside Playwright/Puppeteer)

- **Network (since last navigation unless `includePreservedRequests: true`)**:
  - `list_network_requests({resourceTypes?, includePreservedRequests?, pageSize?, pageIdx?})` -> `{networkRequests: NetworkRequestSummary[], pagination?, text}`
  - `get_network_request({reqid?, requestFilePath?, responseFilePath?})` -> `{networkRequest?: NetworkRequestDetail, text}`
- **Console & DevTools Issues (since last navigation unless `includePreservedMessages: true`)**:
  - `list_console_messages({types?, includePreservedMessages?, includeStackTraces?})` -> `{consoleMessages: ConsoleMessageSummary[], pagination?, text}` (CORS and browser audits appear as `type: 'issue'`)
  - `get_console_message({msgid})` -> `{consoleMessage?: ConsoleMessageDetail, text}` (returns full stack trace or structured DevTools Issue details such as CORS failure reason)
- **CSS cascade & UID lookup**:
  - `take_snapshot({verbose?, filePath?})` -> `{snapshot?, snapshotFilePath?, text}`
  - `findUid(snap, matcher)` -> `string | null` (accepts a snapshot result or `SnapshotNode`; `matcher` can be a substring, `RegExp`, `{role?, name?}`, or `(node) => boolean`)
  - `get_css_styles({uid, computedProperties?})` -> `{matchedStyles?: {element, rules}, pagination?, text}` (note: `rule.properties` is an array on `type === 'matched'` rules and an object map on computed rules; check `Array.isArray(rule.properties)` before calling array methods)
- **Traces, audits, screenshots & escape hatch**:
  - `take_screenshot({filePath?, fullPage?, uid?, format?})` -> `{images?: [{data, mimeType}], text}`
  - `performance_start_trace` / `performance_stop_trace` / `performance_analyze_insight`, `lighthouse_audit`, `screencast_start` / `screencast_stop`, `take_heapsnapshot`
  - `callTool(name, args)` invokes any registered tool dynamically by name.

### Browser Actuation (Standalone Mode Only)

_Skip these when Playwright or Puppeteer owns the page - use `page.*` / `context.*` instead._

- **Pages**: `list_pages()` -> `{pages: PageSummary[], text}`; `new_page({url, background?, isolatedContext?})`; `select_page({pageId, bringToFront?})`; `navigate_page({url?, type?: 'url' | 'back' | 'forward' | 'reload', ignoreCache?})`; `close_page({pageId})`
- **DOM actions & waiting**: `click({uid, dblClick?, includeSnapshot?})`; `fill({uid, value, includeSnapshot?})` (for `<select>`, pass the visible `<option>` label text); `fill_form({elements: [{uid, value}], includeSnapshot?})`; `press_key({key, includeSnapshot?})`; `type_text({text, submitKey?})`; `wait_for({text: [str], timeout?, visible?})`
- **Viewport & script**: `resize_page({width, height})`; `emulate({viewport?, networkConditions?, colorScheme?, ...})`; `evaluate_script({function: '() => ...', args?, waitForStableDom?})` -> `{result?, text}` (`result` is the parsed JSON value)

## Common Gotchas

- **Attach order for guaranteed first-request capture**: Create your initial Playwright/Puppeteer page before calling `attachDevTools({browserUrl})` (or call `await cd4a.list_pages()` after opening a new tab and before navigating) so collectors finish attaching before fast localhost document requests fire.
- **Zero open pages on attach**: When launching headless Chrome externally (e.g. `chromium.launch()`), create a page (`browser.newPage()` or `cd4a.new_page({url})`) before calling page-scoped tools.
- **Playwright `waitUntil`**: Prefer `waitUntil: 'load'` (or explicit locator waits) over `'networkidle'` on local dev servers or pages with polling/failed CORS fetches.
- **Navigation resets collectors by default**: `list_network_requests()` and `list_console_messages()` return entries since the most recent navigation unless `includePreservedRequests: true` / `includePreservedMessages: true` is set.
- **Full TypeScript definitions**: Exported from `chrome-devtools-mcp/sdk` (`DevToolsClient`, `AttachDevToolsOptions`, `SnapshotNode`, `MatchedCssStyles`, `NetworkRequestDetail`, `ConsoleMessageDetail`, `ImageData`).
