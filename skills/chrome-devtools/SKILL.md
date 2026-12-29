---
name: chrome-devtools
description: Uses Chrome DevTools via MCP for efficient debugging, troubleshooting and browser automation. Use when debugging web pages, automating browser interactions, analyzing performance, or inspecting network requests. This skill does not apply to `--slim` mode (MCP configuration).
---

## Core Concepts

**Browser lifecycle**: Browser starts automatically on first tool call using a persistent Chrome profile. Configure via CLI args in the MCP server configuration: `npx chrome-devtools-mcp@latest --help`.
Additional tooling can be enabled by providing the following flags:

- For extension tooling, use the `--categoryExtensions` flag.
- For third-party developer tools exposed by the page, use the `--categoryExperimentalThirdParty` flag.

**Page targeting**: Page-scoped tools require a `pageId` parameter to target a specific page. Use `list_pages` to see available pages and their IDs (e.g. `pageId: 1`), or use the ID returned when creating a page with `new_page`.
Note: For `evaluate_script`, `pageId` is required when targeting pages. However, when `--categoryExtensions` is enabled, `pageId` is optional so you can pass `serviceWorkerId` instead to evaluate inside an extension background service worker.
**Element interaction**: Use `take_snapshot` to get page structure with element `uid`s. Each element has a unique `uid` for interaction. If an element isn't found, take a fresh snapshot - the element may have been removed or the page changed.

## Workflow Patterns

### Before interacting with a page

1. Navigate: `navigate_page` or `new_page`
2. Wait: `wait_for` to ensure content appears (or disappears with `disappear: true`).
3. Snapshot: `take_snapshot` with `pageId` to understand page structure
4. Interact: Use element `uid`s from snapshot for `click`, `fill`, etc., passing the corresponding `pageId`.

### Efficient data retrieval

- Use `filePath` parameter for large outputs (screenshots, snapshots, traces)
- Use `rootUid` on `take_snapshot` to scope snapshots to a specific element subtree
- Use pagination (`pageIdx`, `pageSize`), cursors (`sinceMsgId` on `list_console_messages`), and filtering (`types`, `properties` on `get_css_styles`) to minimize data
- Set `includeSnapshot: false` on `wait_for` and input actions unless you need updated page state
- Pass `waitForStableDom: false` to `evaluate_script` for read-only scripts to avoid waiting for DOM stability

### Tool selection

- **Network mocks**: `mock_network` and `remove_network_mock` require `--categoryNetworkMocks` at server startup.
- **Automation/interaction**: `take_snapshot` (text-based, faster, better for automation)
- **Visual inspection**: `take_screenshot` (when user needs to see visual state)
- **CSS & Styling inspection**: Use `get_css_styles` to inspect computed styles, matched rules, cascade, and CSS variables (pass `properties` to filter to specific properties, or `computedProperties` for unmatched defaults). Treat the output as authoritative.
- **Memory inspection**: Use `get_memory_metrics` (with `collectGarbage: true`) for lightweight JS heap and DOM counts, or `take_heapsnapshot` and `get_heapsnapshot_*` tools for deep leak analysis.
- **Third-party developer tools**: Prefer `list_3p_developer_tools` and `execute_3p_developer_tool` over `evaluate_script` when the page exposes third-party developer tools. These tools require `--categoryExperimentalThirdParty` unless enabled by default.
- **Additional details**: Use `evaluate_script` for runtime DOM/JS data not available via `get_css_styles`, third-party developer tools, or `take_snapshot`.
- **Runtime values**: Use `set_logpoints` to log expressions at script or source-file lines (source maps supported) instead of editing code; read the output with `list_console_messages`.

### Parallel execution

You can send multiple tool calls in parallel, but maintain correct order: navigate → wait → snapshot → interact.

### Using third-party developer tools

Pages and web frameworks can expose structured runtime debugging tools (such as debugging WebMCP tools or tools registered via the `devtoolstooldiscovery` event). These tools are available through `list_3p_developer_tools` and `execute_3p_developer_tool` when `--categoryExperimentalThirdParty` is enabled.

1. **Discover**: Call `list_3p_developer_tools` with the target `pageId` to inspect registered tool names, descriptions, and input schemas. Skip this step if you already know the exact tool name and schema.
2. **Execute**: Call `execute_3p_developer_tool` with `pageId`, `toolName`, and `params` encoded as a JSON object string when parameters are needed.
3. **Troubleshoot**: If no tools are returned, verify that the page is running in a debug or development build where developer tool hooks are enabled and that `pageId` points to the loaded page.

### Testing an extension

> **Before proceeding**: Extension tools (`install_extension`, `list_extensions`, etc.) are only available when the MCP server is started with the `--categoryExtensions` flag. If these tools are not in your tool list, stop and ask the user to update their MCP server configuration:
>
> ```json
> {
>   "mcpServers": {
>     "chrome-devtools": {
>       "command": "npx",
>       "args": ["chrome-devtools-mcp@latest", "--categoryExtensions"]
>     }
>   }
> }
> ```
>
> After updating, the user must restart the MCP server (or their AI client) for the change to take effect.

1. **Install**: Use `install_extension` with the path to the unpacked extension.
2. **Identify**: Get the extension ID from the response or by calling `list_extensions`.
3. **Trigger Action**: Use `trigger_extension_action` to open the popup or side panel if applicable.
4. **Verify Service Worker**: Use `evaluate_script` with `serviceWorkerId` (omitting `pageId` and `args`) to check extension state or trigger background actions. When evaluating in a page, pass `pageId` (omitting `serviceWorkerId`).
5. **Verify Page Behavior**: Navigate to a page where the extension operates and use `take_snapshot` to check if content scripts injected elements or modified the page correctly.

## Troubleshooting

If `chrome-devtools-mcp` is insufficient, guide users to use Chrome DevTools UI:

- https://developer.chrome.com/docs/devtools
- https://developer.chrome.com/docs/devtools/ai-assistance

If there are errors launching `chrome-devtools-mcp` or Chrome, refer to https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/troubleshooting.md.
