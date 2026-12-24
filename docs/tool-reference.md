<!-- AUTO GENERATED DO NOT EDIT - run 'npm run gen' to update-->

# Chrome DevTools MCP Tool Reference

- **[Input automation](#input-automation)** (10 tools)
  - [`click`](#click)
  - [`drag`](#drag)
  - [`fill`](#fill)
  - [`fill_form`](#fill_form)
  - [`handle_dialog`](#handle_dialog)
  - [`hover`](#hover)
  - [`press_key`](#press_key)
  - [`type_text`](#type_text)
  - [`upload_file`](#upload_file)
  - [`click_at`](#click_at)
- **[Navigation automation](#navigation-automation)** (6 tools)
  - [`close_page`](#close_page)
  - [`list_pages`](#list_pages)
  - [`navigate_page`](#navigate_page)
  - [`new_page`](#new_page)
  - [`select_page`](#select_page)
  - [`wait_for`](#wait_for)
- **[Emulation](#emulation)** (2 tools)
  - [`emulate`](#emulate)
  - [`resize_page`](#resize_page)
- **[Performance](#performance)** (4 tools)
  - [`performance_analyze_custom_track`](#performance_analyze_custom_track)
  - [`performance_analyze_insight`](#performance_analyze_insight)
  - [`performance_start_trace`](#performance_start_trace)
  - [`performance_stop_trace`](#performance_stop_trace)
- **[Network](#network)** (2 tools)
  - [`get_network_request`](#get_network_request)
  - [`list_network_requests`](#list_network_requests)
- **[Debugging](#debugging)** (14 tools)
  - [`evaluate_script`](#evaluate_script)
  - [`get_console_message`](#get_console_message)
  - [`get_css_styles`](#get_css_styles)
  - [`get_devtools_comments`](#get_devtools_comments)
  - [`lighthouse_audit`](#lighthouse_audit)
  - [`list_console_messages`](#list_console_messages)
  - [`open_devtools`](#open_devtools)
  - [`resolve_devtools_comment`](#resolve_devtools_comment)
  - [`reveal_in_devtools`](#reveal_in_devtools)
  - [`screencast_start`](#screencast_start)
  - [`screencast_stop`](#screencast_stop)
  - [`set_logpoints`](#set_logpoints)
  - [`take_screenshot`](#take_screenshot)
  - [`take_snapshot`](#take_snapshot)
- **[Memory](#memory)** (15 tools)
  - [`analyze_heapsnapshot_contexts`](#analyze_heapsnapshot_contexts)
  - [`close_heapsnapshot`](#close_heapsnapshot)
  - [`compare_heapsnapshots`](#compare_heapsnapshots)
  - [`get_heapsnapshot_class_nodes`](#get_heapsnapshot_class_nodes)
  - [`get_heapsnapshot_details`](#get_heapsnapshot_details)
  - [`get_heapsnapshot_dominators`](#get_heapsnapshot_dominators)
  - [`get_heapsnapshot_duplicate_strings`](#get_heapsnapshot_duplicate_strings)
  - [`get_heapsnapshot_edges`](#get_heapsnapshot_edges)
  - [`get_heapsnapshot_object_details`](#get_heapsnapshot_object_details)
  - [`get_heapsnapshot_retainers`](#get_heapsnapshot_retainers)
  - [`get_heapsnapshot_retaining_paths`](#get_heapsnapshot_retaining_paths)
  - [`get_heapsnapshot_summary`](#get_heapsnapshot_summary)
  - [`get_memory_metrics`](#get_memory_metrics)
  - [`query_heapsnapshot_objects`](#query_heapsnapshot_objects)
  - [`take_heapsnapshot`](#take_heapsnapshot)
- **[Network mocks](#network-mocks)** (2 tools)
  - [`mock_network`](#mock_network)
  - [`remove_network_mock`](#remove_network_mock)
- **[Extensions](#extensions)** (5 tools)
  - [`install_extension`](#install_extension)
  - [`list_extensions`](#list_extensions)
  - [`reload_extension`](#reload_extension)
  - [`trigger_extension_action`](#trigger_extension_action)
  - [`uninstall_extension`](#uninstall_extension)
- **[Third-party](#third-party)** (2 tools)
  - [`execute_3p_developer_tool`](#execute_3p_developer_tool)
  - [`list_3p_developer_tools`](#list_3p_developer_tools)
- **[WebMCP](#webmcp)** (2 tools)
  - [`execute_webmcp_tool`](#execute_webmcp_tool)
  - [`list_webmcp_tools`](#list_webmcp_tools)
- **[Progressive Web Apps](#progressive-web-apps)** (4 tools)
  - [`get_os_app_state`](#get_os_app_state)
  - [`install_pwa`](#install_pwa)
  - [`launch_pwa`](#launch_pwa)
  - [`uninstall_pwa`](#uninstall_pwa)
- **[WebAuthn](#webauthn)** (1 tools)
  - [`configure_webauthn`](#configure_webauthn)

## Input automation

### `click`

**Description:** Clicks on the provided element

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **uid** (string) **(required)**: The uid of an element on the page from the page content snapshot
- **button** (enum: "left", "right", "middle") _(optional)_: The mouse button to press. Default is "left".
- **dblClick** (boolean) _(optional)_: Set to true for double clicks. Default is false.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.
- **waitForNetworkIdle** (boolean) _(optional)_: If true, wait briefly for network activity triggered by the [`click`](#click) to settle before returning. Default is false.

---

### `drag`

**Description:** [`Drag`](#drag) an element onto another element

**Parameters:**

- **from_uid** (string) **(required)**: The uid of the element to [`drag`](#drag)
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **to_uid** (string) **(required)**: The uid of the element to drop into
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

### `fill`

**Description:** Type text into an input, text area or select an option from a &lt;select&gt; element.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **uid** (string) **(required)**: The uid of an element on the page from the page content snapshot
- **value** (string) **(required)**: Value to [`fill`](#fill) in. Use visible option text for &lt;select&gt;, "HH:MM" (24-hour) for time inputs, "true"/"false" for checkboxes/toggles, and "true" for radio buttons.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.
- **submit** (boolean) _(optional)_: If true, press Enter after filling the element to submit the form or search. Default is false.

---

### `fill_form`

**Description:** [`Fill`](#fill) out multiple form elements (inputs, selects, checkboxes, radios) at once. ALWAYS prefer this tool over multiple individual '[`fill`](#fill)' or '[`click`](#click)' calls when interacting with forms. It is significantly faster, more reliable, and reduces turn count. Example: [`Fill`](#fill) username, password, and check "Remember Me" in one call.

**Parameters:**

- **elements** (array) **(required)**: Elements from snapshot to [`fill`](#fill) out.
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

### `handle_dialog`

**Description:** If a browser dialog was opened, use this command to handle it

**Parameters:**

- **action** (enum: "accept", "dismiss") **(required)**: Whether to dismiss or accept the dialog
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **promptText** (string) _(optional)_: Optional prompt text to enter into the dialog.

---

### `hover`

**Description:** [`Hover`](#hover) over the provided element

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **uid** (string) **(required)**: The uid of an element on the page from the page content snapshot
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

### `press_key`

**Description:** Press a key or key combination. Use this when other input methods like [`fill`](#fill)() cannot be used (e.g., keyboard shortcuts, navigation keys, or special key combinations). Note: On macOS, native &lt;select&gt; elements cannot be operated with ArrowDown/Enter via [`press_key`](#press_key); use [`fill`](#fill)() on the combobox or [`click`](#click)() on the option instead.

**Parameters:**

- **key** (string) **(required)**: A key or a combination (e.g., "Enter", "Control+A", "Control++", "Control+Shift+R"). Modifiers: Control, Shift, Alt, Meta
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

### `type_text`

**Description:** Type text using keyboard into a previously focused input

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **text** (string) **(required)**: The text to type
- **submitKey** (string) _(optional)_: Optional key to press after typing. E.g., "Enter", "Tab", "Escape"

---

### `upload_file`

**Description:** Upload a file through a provided element.

**Parameters:**

- **filePaths** (array) **(required)**: One or more files paths to upload. File paths have to be local to the browser instance (not the MCP).
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **uid** (string) **(required)**: The uid of the file input element or an element that will open file chooser on the page from the page content snapshot
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

### `click_at`

**Description:** Clicks at the provided coordinates (requires flag: --experimentalVision=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **x** (number) **(required)**: The x coordinate
- **y** (number) **(required)**: The y coordinate
- **button** (enum: "left", "right", "middle") _(optional)_: The mouse button to press. Default is "left".
- **dblClick** (boolean) _(optional)_: Set to true for double clicks. Default is false.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.

---

## Navigation automation

### `close_page`

**Description:** Closes the page by its index. The last open page cannot be closed.

**Parameters:**

- **pageId** (number) **(required)**: The ID of the page to close. Call [`list_pages`](#list_pages) to list pages.

---

### `list_pages`

**Description:** Get a list of pages including extension service workers open in the browser.

**Parameters:** None

---

### `navigate_page`

**Description:** Go to a URL, or back, forward, or reload. Use project URL if not specified otherwise.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **handleBeforeUnload** (enum: "accept", "dismiss") _(optional)_: Whether to auto accept or beforeunload dialogs triggered by this navigation. Default is accept.
- **ignoreCache** (boolean) _(optional)_: Whether to ignore cache on reload.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.
- **initScript** (string) _(optional)_: A JavaScript script to be executed on each new document before any other scripts for the next navigation.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **type** (enum: "url", "back", "forward", "reload") _(optional)_: Navigate the page by URL, back or forward in history, or reload.
- **url** (string) _(optional)_: Target URL (only type=url)

---

### `new_page`

**Description:** Open a new tab and load a URL. Use project URL if not specified otherwise.

**Parameters:**

- **url** (string) **(required)**: URL to load in a new page.
- **background** (boolean) _(optional)_: Whether to open the page in the background without bringing it to the front. Default is false (foreground).
- **includeSnapshot** (boolean) _(optional)_: Whether to include a snapshot in the response. Default is false.
- **isolatedContext** (string) _(optional)_: If specified, the page is created in an isolated browser context with the given name. Pages in the same browser context share cookies and storage. Pages in different browser contexts are fully isolated (useful for clean-slate testing of cookies and authentication).
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.

---

### `select_page`

**Description:** Select a page as a context for future tool calls.

**Parameters:**

- **pageId** (number) **(required)**: The ID of the page to select. Call [`list_pages`](#list_pages) to get available pages.
- **bringToFront** (boolean) _(optional)_: Whether to focus the page and bring it to the top.

---

### `wait_for`

**Description:** Wait for the specified text to appear (or disappear when disappear is true) on the selected page. By default, hidden text is also matched. Set visible to true to match only visible text.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **text** (array) **(required)**: Non-empty list of texts. Each value matches an accessible name exactly or is a substring of DOM text. Matching is case-sensitive and normalizes ASCII whitespace. Resolves when any value appears, or when all values disappear if disappear is true.
- **disappear** (boolean) _(optional)_: If true, wait until none of the specified texts are present on the page (for example, waiting for a loading spinner to disappear). Default is false.
- **includeSnapshot** (boolean) _(optional)_: Whether to include a page snapshot in the response. Default is true. Set to false to avoid extra tokens when only waiting for a condition.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **visible** (boolean) _(optional)_: If true, match only visible text (wait until matching text becomes visible, or no longer visible when disappear is true). By default, hidden text also counts.

---

## Emulation

### `emulate`

**Description:** Emulates various features on the target page. Each call replaces all emulation settings (except extraHttpHeaders), so pass all desired settings in a single call.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **colorScheme** (enum: "dark", "light", "auto") _(optional)_: [`Emulate`](#emulate) the dark or the light mode. Omit or set to "auto" to reset to the default.
- **cpuThrottlingRate** (number) _(optional)_: Represents the CPU slowdown factor. Omit or set the rate to 1 to disable throttling
- **extraHttpHeaders** (string) _(optional)_: Extra HTTP headers as a JSON string object, e.g. {"X-Custom": "value", "Authorization": "Bearer token"}. Headers are included into every HTTP request originating from the page and persist across navigations until cleared. Pass an empty string to clear all extra headers.
- **forcedColors** (enum: "active", "none", "auto") _(optional)_: [`Emulate`](#emulate) the `forced-colors` CSS media feature. Omit or set to "auto" to reset to the default.
- **geolocation** (string) _(optional)_: Geolocation (`&lt;latitude&gt;,&lt;longitude&gt;`) to [`emulate`](#emulate). Latitude between -90 and 90. Longitude between -180 and 180. Omit to clear the geolocation override.
- **networkConditions** (enum: "Offline", "Slow 3G", "Fast 3G", "Slow 4G", "Fast 4G") _(optional)_: Throttle network. Omit to disable throttling.
- **prefersContrast** (enum: "more", "less", "custom", "no-preference", "auto") _(optional)_: [`Emulate`](#emulate) the `prefers-contrast` CSS media feature. Omit or set to "auto" to reset to the default.
- **prefersReducedMotion** (enum: "reduce", "no-preference", "auto") _(optional)_: [`Emulate`](#emulate) the `prefers-reduced-motion` CSS media feature. Omit or set to "auto" to reset to the default.
- **userAgent** (string) _(optional)_: User agent to [`emulate`](#emulate). Omit or set to empty string to clear the user agent override.
- **viewport** (string) _(optional)_: [`Emulate`](#emulate) device viewports '&lt;width&gt;x&lt;height&gt;x&lt;devicePixelRatio&gt;[,mobile][,touch][,landscape]'. 'touch' and 'mobile' to [`emulate`](#emulate) mobile devices. 'landscape' to [`emulate`](#emulate) landscape mode. Omit to clear the viewport override.

---

### `resize_page`

**Description:** Requests the specified page dimensions. Chrome may enforce a minimum window size, so the resulting page dimensions can differ from the requested values.

**Parameters:**

- **height** (integer) **(required)**: Page height
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **width** (integer) **(required)**: Page width

---

## Performance

### `performance_analyze_custom_track`

**Description:** Analyzes a custom extensibility track (from console.timeStamp or performance.measure) in the most recently recorded performance trace, returning top entry inclusive durations and paginated individual entries. Applies only to custom tracks listed under "# Custom tracks" in the trace summary, not built-in tracks such as Main, Network, or Frames.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **trackName** (string) **(required)**: Name of the custom track to inspect, as shown in the trace summary.
- **max** (number) _(optional)_: Optional end time in absolute trace-clock microseconds from Trace bounds.
- **min** (number) _(optional)_: Optional start time in absolute trace-clock microseconds from Trace bounds.
- **pageIdx** (integer) _(optional)_: Zero-based page index of entries to return. Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum number of entries to return per page (1-500). Defaults to 50.
- **trackGroup** (string) _(optional)_: Optional track group name to disambiguate tracks with the same name.

---

### `performance_analyze_insight`

**Description:** Provides more detailed information on a specific Performance Insight of an insight set that was highlighted in the results of a trace recording.

**Parameters:**

- **insightName** (string) **(required)**: The name of the Insight you want more information on. For example: "DocumentLatency" or "LCPBreakdown"
- **insightSetId** (string) **(required)**: The id for the specific insight set. Only use the ids given in the "Available insight sets" list.
- **pageId** (number) **(required)**: Targets a specific page by ID.

---

### `performance_start_trace`

**Description:** Start a performance trace on the target webpage. Use to find frontend performance issues, Core Web Vitals (LCP, INP, CLS), and improve page load speed.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **autoStop** (boolean) _(optional)_: Determines if the trace recording should be automatically stopped.
- **filePath** (string) _(optional)_: The absolute file path, or a file path relative to the current working directory, to save the raw trace data. For example, trace.json.gz (compressed) or trace.json (uncompressed). When autoStop is false, this path is used unless [`performance_stop_trace`](#performance_stop_trace) specifies another path.
- **ignoreCache** (boolean) _(optional)_: Whether to bypass the HTTP cache when reloading the page, to measure a cold page load. Only applies if reload is true. Active network mocks always disable the page HTTP cache.
- **reload** (boolean) _(optional)_: Determines if, once tracing has started, the target page should be automatically reloaded. Navigate the page to the right URL using the [`navigate_page`](#navigate_page) tool BEFORE starting the trace if reload or autoStop is set to true.

---

### `performance_stop_trace`

**Description:** Stop the active performance trace recording on the target webpage.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **filePath** (string) _(optional)_: The absolute file path, or a file path relative to the current working directory, to save the raw trace data. For example, trace.json.gz (compressed) or trace.json (uncompressed). If omitted, uses the path provided to [`performance_start_trace`](#performance_start_trace).

---

## Network

### `get_network_request`

**Description:** Gets a network request by an optional reqid, if omitted returns the currently selected request in the DevTools Network panel. Useful for inspecting request headers (including 'Cookie') and response headers (including 'Set-Cookie' and directives).

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includeAllHeaders** (boolean) _(optional)_: Include all request headers including boilerplate browser headers (sec-ch-ua*, sec-fetch-*, user-agent). Default is false.
- **reqid** (number) _(optional)_: The reqid of the network request. If omitted returns the currently selected request in the DevTools Network panel.
- **requestFilePath** (string) _(optional)_: The absolute or relative path to a .network-request file to save the request body to. If omitted, the body is returned inline.
- **responseFilePath** (string) _(optional)_: The absolute or relative path to a .network-response file to save the response body to. If omitted, the body is returned inline.
- **serviceWorkerId** (string) _(optional)_: Get the request from the service worker with this ID shown by [`list_pages`](#list_pages) (sw-N) instead of the page. Requires reqid, using the reqid listed for that service worker.

---

### `list_network_requests`

**Description:** Lists the most recent requests for the target page since the last navigation. With serviceWorkerId, lists the requests of that extension service worker instead.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includePreservedRequests** (boolean) _(optional)_: Set to true to return the preserved requests over the last 3 navigations. Ignored when serviceWorkerId is set.
- **pageIdx** (integer) _(optional)_: Page number to return (0-based). When omitted, returns the first page. Ignored unless pageSize is set.
- **pageSize** (integer) _(optional)_: Maximum number of requests to return. When omitted, returns all requests.
- **resourceTypes** (array) _(optional)_: Filter requests to only return requests of the specified resource types. When omitted or empty, returns all requests.
- **serviceWorkerId** (string) _(optional)_: List requests made by the service worker with this ID shown by [`list_pages`](#list_pages) (sw-N) instead of the page. The page selected by pageId is still used for the call and its console errors may be appended.

---

## Debugging

### `evaluate_script`

**Description:** Evaluate JavaScript inside the target page or service worker. The source can be provided inline or loaded from a local file. Returns the response as JSON, so returned values have to be JSON-serializable.

**Parameters:**

- **args** (array) _(optional)_: An optional list of arguments (element uids from the page content snapshot) to pass to the function.
- **dialogAction** (string) _(optional)_: Handle dialogs while execution. "accept", "dismiss", or string for response of window.prompt. Defaults to accept.
- **filePath** (string) _(optional)_: The absolute or relative path to a file to save the script output to. If omitted, the output is returned inline.
- **format** (enum: "function", "script") _(optional)_: How to interpret the source. "function" treats it as a function declaration and supports args. "script" evaluates it as classic JavaScript and does not support args. Defaults to "function". ECMAScript modules are not supported.
- **function** (string) _(optional)_: JavaScript source to execute in the target page. Provide either this or sourcePath, but not both. The source is interpreted according to format.
  Example without arguments: `() => document.title` or `async () => await fetch("example.com")`.
  Example with arguments: `(el) => el.innerText`

- **pageId** (number) _(optional)_: Targets a specific page by ID. Required when not evaluating in a service worker.
- **serviceWorkerId** (string) _(optional)_: The optional service worker id to evaluate the script in. If provided, 'pageId' should be omitted. Note: 'args' (element UIDs) cannot be used when evaluating in a service worker.
- **sourcePath** (string) _(optional)_: The absolute or relative path to a JavaScript file on the MCP server's local filesystem. Provide either this or function, but not both.
- **waitForStableDom** (boolean) _(optional)_: Wait for DOM stability after execution. Pass false for read-only scripts to avoid unnecessary latency. Defaults to true.

---

### `get_console_message`

**Description:** Gets a console message by its ID. You can get all messages by calling [`list_console_messages`](#list_console_messages).

**Parameters:**

- **msgid** (number) **(required)**: The msgid of a console message from [`list_console_messages`](#list_console_messages): for the page, or for the service worker when serviceWorkerId is set.
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **serviceWorkerId** (string) _(optional)_: Get the message from the service worker with this ID shown by [`list_pages`](#list_pages) (sw-N) instead of the page. pageId is ignored when set. Stack traces are not available for service worker messages.

---

### `get_css_styles`

**Description:** Retrieve computed styles, matched CSS rules, inline styles (element.style), inherited styles, custom properties, and cascade wrappers (@layer, @media, @container, @scope) for an element identified by its UID.
Computed styles for the target element itself (not its pseudo-elements) appears as the first entry, showing display, width, height, and properties from matched or inherited rules; pass computedProperties to include additional CSS properties in Computed styles.
Matched CSS rules follow from highest to lowest cascade precedence and include source line numbers (e.g. index:196). Active (winning) declarations have no prefix tag, shorthands whose longhands are partially overridden are prefixed with [partially overloaded: ...], and fully overridden declarations are prefixed with [overloaded]. Declarations referencing custom properties via var() include their resolved token values as inline comments (e.g. color: var(--brand); /* #ff0000 */). Computed styles shows final browser-computed longhand values.
Treat the matched cascade and computed values as authoritative.
Results are paginated (10 entries per page by default); use pageIdx to page through the remaining rules. Requires a UID from [`take_snapshot`](#take_snapshot).

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **uid** (string) **(required)**: The uid of the element on the page from the page content snapshot to inspect CSS styles for
- **computedProperties** (array) _(optional)_: Additional CSS property names (in kebab-case, e.g. "position", "z-index", "overflow") to include in Computed styles even when not matched by any CSS rule.
- **includeUnusedCustomProperties** (boolean) _(optional)_: Include unreferenced inherited CSS custom properties (--*). Default is false.
- **includeUserAgentStyles** (boolean) _(optional)_: Include user-agent stylesheet rules. Default is false.
- **pageIdx** (integer) _(optional)_: Page number to return (0-based). Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: Maximum number of CSS rules to return per page. Defaults to 10.
- **properties** (array) _(optional)_: Filter Computed styles and matched/inherited CSS rules to only these property names (shorthands and custom properties supported).

---

### `get_devtools_comments`

**Description:** Retrieve user comments from the DevTools window for the page. If no comment is pending, waits up to `timeout` ms for the user to send one, then returns. Call it again to keep waiting.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includeTransmitted** (boolean) _(optional)_: Also return open comment threads that an earlier call already returned. Threads returned again have "Previously delivered: true". Resolved threads are never returned. When such threads exist, the call returns immediately without waiting. Do not set it while polling for new comments.
- **timeout** (integer) _(optional)_: Maximum time in milliseconds to wait for a new comment when none is pending. Defaults to 10000, maximum 30000. Set to 0 to return immediately without waiting.

---

### `lighthouse_audit`

**Description:** Get Lighthouse scores, failing audits, and the DOM nodes they flag for accessibility, SEO, best practices, and agentic browsing. Full reports are saved to disk. This excludes performance. For performance audits, run [`performance_start_trace`](#performance_start_trace)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **device** (enum: "desktop", "mobile") _(optional)_: Device to [`emulate`](#emulate).
- **mode** (enum: "navigation", "snapshot") _(optional)_: "navigation" reloads &amp; audits. "snapshot" analyzes current state.
- **outputDirPath** (string) _(optional)_: Directory for reports. If omitted, uses temporary files.

---

### `list_console_messages`

**Description:** List all console messages for the target page since the last navigation. This includes console messages originating from extensions content scripts.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **includePreservedMessages** (boolean) _(optional)_: Set to true to return the preserved messages over the last 3 navigations.
- **includeStackTraces** (boolean) _(optional)_: Set to true to include the stack trace for each message when available. Increases the response size.
- **pageIdx** (integer) _(optional)_: Page number to return (0-based). When omitted, returns the first page. Ignored unless pageSize is set.
- **pageSize** (integer) _(optional)_: Maximum number of messages to return. When omitted, returns all messages.
- **serviceWorkerId** (string) _(optional)_: Filter messages by the service worker ID shown by [`list_pages`](#list_pages) (sw-N).
- **sinceMsgId** (integer) _(optional)_: Only return console messages with msgid greater than this value.
- **types** (array) _(optional)_: Filter messages to only return messages of the specified resource types. When omitted or empty, returns all messages.

---

### `open_devtools`

**Description:** Open a DevTools window for the selected page.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.

---

### `resolve_devtools_comment`

**Description:** Append an agent reply to a DevTools comment thread and mark it as resolved.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **threadId** (string) **(required)**: The unique identifier of the comment thread to resolve (e.g. "comment-1").
- **replyText** (string) _(optional)_: Optional reply explanation from the AI agent to append to the resolved comment thread.

---

### `reveal_in_devtools`

**Description:** Navigate DevTools to a specified panel and highlight a target DOM node or network request. The parameters uid and reqid are mutually exclusive.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **panelName** (string) _(optional)_: The target DevTools panel (e.g. "elements", "network", "sources", "console").
- **reqid** (number) _(optional)_: Optional network request ID to reveal in the Network panel.
- **uid** (string) _(optional)_: Optional snapshot element UID to reveal in the Elements panel.

---

### `screencast_start`

**Description:** Starts recording a screencast (video) of the target page, or of its browser window when browserWindow is true.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **browserWindow** (boolean) _(optional)_: Set to true to record the browser window that shows the target page instead of only the page viewport, including browser UI and docked DevTools. Shows the active tab of the window. Requires Chrome 159 or later; older versions ignore this parameter and record only the page. Not supported in chrome-headless-shell or for undocked DevTools windows. Defaults to false.
- **filePath** (string) _(optional)_: Output file path (.mp4). Uses mkdtemp to generate a unique path if not provided.

---

### `screencast_stop`

**Description:** Stops the active screencast recording on the target page.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.

---

### `set_logpoints`

**Description:** Set the complete set of logpoints of the selected page: logpoints not in the list are removed, new ones are added, and an empty list removes all. A logpoint logs expressions to the console every time a line executes, without pausing or changing the source, like logpoints in the DevTools Sources panel. Locations are script URLs or original source files resolved through source maps (not available with --no-source-maps; scripts in workers and out-of-process iframes are not supported). A location in a generated script moves to its original source line when a source map covers it, and locations on the same line become one logpoint with the last expression. Output appears in [`list_console_messages`](#list_console_messages); an expression that throws produces an error message without text. Logpoints survive reloads and navigations until removed or the page is closed. The response lists the resulting logpoints and where they are bound.

**Parameters:**

- **logpoints** (array) **(required)**: Logpoints formatted as &lt;url&gt;:&lt;lineNumber&gt;[:&lt;columnNumber&gt;] &lt;expression&gt;. The url is a script URL or the path of an original source file from a source map, exact or as a path suffix (e.g. "src/app.ts"). Line and column numbers are 1-based in the coordinates of the url; a line without executable code moves to the next possible location. The expression is evaluated like console.log() arguments in the scope of the location, where local variables are accessible by their original names, and runs before the line executes, so a variable declared on that line is not set yet. [`list_console_messages`](#list_console_messages) shows objects as [object Object]: read them with [`get_console_message`](#get_console_message), or log JSON.stringify(value) for plain data. Example: "src/cart.ts:42 'cart total:', cart.total, cart.items.length". Pass an empty array to remove all logpoints.
- **pageId** (number) **(required)**: Targets a specific page by ID.

---

### `take_screenshot`

**Description:** Take a screenshot of the page or element.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **filePath** (string) _(optional)_: The absolute path, or a path relative to the current working directory, to save the screenshot to instead of attaching it to the response.
- **format** (enum: "png", "jpeg", "webp") _(optional)_: Type of format to save the screenshot as. Default is "png"
- **fullPage** (boolean) _(optional)_: If set to true takes a screenshot of the full page instead of the currently visible viewport. Incompatible with uid.
- **omitBackground** (boolean) _(optional)_: Hide the default white background, allowing transparent PNG and WebP screenshots. Does not remove CSS backgrounds. Ignored for JPEG.
- **quality** (number) _(optional)_: Compression quality for JPEG and WebP formats (0-100). Higher values mean better quality but larger file sizes. Ignored for PNG format.
- **uid** (string) _(optional)_: The uid of an element on the page from the page content snapshot. If omitted, takes a page screenshot.

---

### `take_snapshot`

**Description:** Take a text snapshot of the target page based on the a11y tree. The snapshot lists page elements along with a unique
identifier (uid). Always use the latest snapshot. Prefer taking a snapshot over taking a screenshot. The snapshot indicates the element selected
in the DevTools Elements panel (if any).

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **filePath** (string) _(optional)_: The absolute path, or a path relative to the current working directory, to save the snapshot to instead of attaching it to the response.
- **rootUid** (string) _(optional)_: Optional uid of an element from a previous snapshot to scope the snapshot to that element subtree.
- **verbose** (boolean) _(optional)_: Whether to include all possible information available in the full a11y tree. Default is false.

---

## Memory

### `analyze_heapsnapshot_contexts`

**Description:** Loads and caches a memory heapsnapshot to identify and rank closure contexts holding dead captured fields—variables no remaining live closure can read. Scopes are ranked globally by the retained size of these dead values to provide a prioritizing heuristic, rather than an exact measure of reclaimable bytes.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.
- **retainedSize** (string) _(optional)_: Inclusive range for the dead-field score of a context (e.g. "10KB", "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.
- **scopeInfoNodeId** (integer) _(optional)_: Only return contexts declared by the scope with this ScopeInfo node id, as reported in the scope header of a previous call.

---

### `close_heapsnapshot`

**Description:** Closes a previously loaded and cached memory heapsnapshot, freeing its memory.

**Parameters:**

- **filePath** (string) **(required)**: A path to the .heapsnapshot file to close.

---

### `compare_heapsnapshots`

**Description:** Loads and caches two memory heapsnapshots and returns the comparison. If classIndex is provided, returns detailed diff for that class, otherwise returns summary diff.

**Parameters:**

- **baseFilePath** (string) **(required)**: A path to the base .heapsnapshot file (earlier snapshot).
- **currentFilePath** (string) **(required)**: A path to the current .heapsnapshot file (later snapshot).
- **classIndex** (number) _(optional)_: Optional 0-based index of the class in the summary list to filter results, showing individual objects.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.

---

### `get_heapsnapshot_class_nodes`

**Description:** Loads and caches a memory heapsnapshot and returns instances of a specific class with their IDs.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **id** (number) **(required)**: The ID for the class, obtained from details.
- **filterName** (enum: "objectsRetainedByDetachedDomNodes", "objectsRetainedByConsole", "objectsRetainedByEventHandlers", "objectsRetainedByContexts", "sharedNativeContext", "noNativeContext", "attributedToSpecificNativeContext") _(optional)_: An optional filter to apply to the nodes.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **objectId** (number) _(optional)_: The object ID (nodeId) of the specific native context to filter by when filterName is attributedToSpecificNativeContext.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.

---

### `get_heapsnapshot_details`

**Description:** Loads and caches a memory heapsnapshot and returns all available information including statistics, static data, and aggregated node information. Supports pagination for aggregates.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **filterName** (enum: "objectsRetainedByDetachedDomNodes", "objectsRetainedByConsole", "objectsRetainedByEventHandlers", "objectsRetainedByContexts", "sharedNativeContext", "noNativeContext", "attributedToSpecificNativeContext") _(optional)_: An optional filter to apply to the aggregates.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **objectId** (number) _(optional)_: The object ID (nodeId) of the specific native context to filter by when filterName is attributedToSpecificNativeContext.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.

---

### `get_heapsnapshot_dominators`

**Description:** Loads and caches a memory heapsnapshot and returns the dominator chain for a specific node ID. This helps to identify which objects are keeping the target node alive.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **nodeId** (number) **(required)**: The node ID to get the dominator chain for.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.

---

### `get_heapsnapshot_duplicate_strings`

**Description:** Loads and caches a memory heapsnapshot and returns duplicate strings grouped by their value.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **maxNodeIds** (integer) _(optional)_: Maximum node IDs per group. Defaults to 10. Set to the group count to include all IDs.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.

---

### `get_heapsnapshot_edges`

**Description:** Loads and caches a memory heapsnapshot and returns outgoing edges (references) for a specific node ID.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **nodeId** (number) **(required)**: The node ID to get outgoing edges for.
- **excludePrimitives** (boolean) _(optional)_: Whether to exclude primitive target nodes. Default is true.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.
- **retainedSize** (string) _(optional)_: Inclusive retained size range (e.g. "1MB-2MB", "-1MB", or "1MB-") for target nodes. A single value is treated as a minimum. Currently, only the lower bound is applied.
- **sortBy** (enum: "retainedSize", "selfSize", "name") _(optional)_: Sort order for edges. Default is retainedSize.

---

### `get_heapsnapshot_object_details`

**Description:** Loads and caches a memory heapsnapshot and returns detailed information about a specific object by its node ID, including size, type, distance, and DOM detachedness.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **nodeId** (number) **(required)**: The node ID to get object details for.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.

---

### `get_heapsnapshot_retainers`

**Description:** Loads and caches a memory heapsnapshot and returns retainers for a specific node ID.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **nodeId** (number) **(required)**: The node ID to get retainers for.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.

---

### `get_heapsnapshot_retaining_paths`

**Description:** Loads and caches a memory heapsnapshot and returns retaining paths for a specific node ID. This helps to understand why a node is not being garbage collected.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **nodeId** (number) **(required)**: The node ID to get retaining paths for.
- **maxDepth** (number) _(optional)_: The maximum depth to search for retaining paths.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **maxNodes** (number) _(optional)_: The maximum number of nodes to return.
- **maxSiblings** (number) _(optional)_: The maximum number of siblings to return.

---

### `get_heapsnapshot_summary`

**Description:** Loads and caches a memory heapsnapshot and returns snapshot summary stats, including native contexts and their sizes, and retained by context summary.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.

---

### `get_memory_metrics`

**Description:** Return lightweight JS heap and DOM memory metrics for the target page via CDP Performance.getMetrics, optionally forcing garbage collection first.

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **collectGarbage** (boolean) _(optional)_: If true, trigger V8 garbage collection (HeapProfiler.collectGarbage) before reading metrics. Default is false.

---

### `query_heapsnapshot_objects`

**Description:** Loads and caches a memory heapsnapshot and queries objects matching specific filters (className, propertyName, nodeType, retainedSize, selfSize, isDetached, sortBy).

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to read.
- **className** (string) _(optional)_: Optional case-insensitive regex matching object class name. Escape special characters to match them literally.
- **isDetached** (boolean) _(optional)_: Whether to filter for detached DOM nodes.
- **maxNameLength** (integer) _(optional)_: Maximum length of names before truncation. Defaults to 100.
- **nodeType** (string) _(optional)_: Optional V8 node type filter (e.g. object, closure, string, array, code).
- **pageIdx** (integer) _(optional)_: The zero-based page index. Defaults to 0 (the first page).
- **pageSize** (integer) _(optional)_: The maximum number of items to return per page. Defaults to 50.
- **propertyName** (string) _(optional)_: Optional case-insensitive regex matching property names of outgoing reference edges. Escape special characters to match them literally.
- **retainedSize** (string) _(optional)_: Inclusive retained size range (e.g. "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.
- **selfSize** (string) _(optional)_: Inclusive self size range (e.g. "1MB-2MB", "-1MB", or "1MB-"). A single value is treated as a minimum.
- **sortBy** (enum: "retainedSize", "selfSize", "id") _(optional)_: Sort order for results. Default is retainedSize.

---

### `take_heapsnapshot`

**Description:** Capture a heap snapshot of the target page. Use to analyze the memory distribution of JavaScript objects and debug memory leaks.

**Parameters:**

- **filePath** (string) **(required)**: A path to a .heapsnapshot file to save the heapsnapshot to.
- **pageId** (number) **(required)**: Targets a specific page by ID.

---

## Network mocks

> NOTE: The Network mocks category is not active by default. Use the '--categoryNetworkMocks' flag.

### `mock_network`

**Description:** Inspect or update network mocks for a page. With no actions, list mocks matching the supplied filters, or all mocks when no filters are given. Providing abort (including false), allowOrigin, body, or upstream updates the exact route/resourceType pair; omitted actions keep existing settings. Remove and recreate a mock to clear its source or allowOrigin. An omitted route matches any URL. Other mocks are preserved. abort=true suppresses its response and allowOrigin header. The most recently updated matching mock wins and persists across navigations. Configure before navigating or reloading; inspection shows hit counts and replacement errors. allowOrigin requires a body or upstream source. Upstream responses use server-side GET/HEAD fetches. Changes are rejected during a performance trace. Mocks disable the page HTTP cache and intercept every request, affecting measurements. Service workers can bypass mocks. Use [`remove_network_mock`](#remove_network_mock) to remove mocks. (requires flag: --categoryNetworkMocks=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **abort** (boolean) _(optional)_: Abort matching requests when true. When false, use the stored body or upstream source, or send the request to the network if neither is set. A mock without a source still wins over older matching mocks. Abortion takes precedence over body, upstream, and allowOrigin.
- **allowOrigin** (string) _(optional)_: Set the Access-Control-Allow-Origin response header to `*`, `null`, or a serialized origin such as https://example.com. Requires body or upstream, either supplied now or already set on the mock. This does not configure preflight or credential headers.
- **body** (string) _(optional)_: Local response body file, revalidated and reread for every request. Content-Type follows its extension. Mutually exclusive with upstream.
- **resourceType** (enum: "document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "prefetch", "eventsource", "manifest", "signedexchange", "ping", "cspviolationreport", "preflight", "fedcm", "other") _(optional)_: Restrict requests and stored mock filters to this resource type. Omit to inspect/remove all types or configure a mock for any type.
- **route** (string) _(optional)_: Absolute URLPattern, e.g. https://example.com/app.js or `*://*:*/app.js`. Use `*` for wildcards; omitted query strings match any query. Regex and `:name` groups are rejected. Inspection and removal compare the stored pattern exactly. Omit to inspect/remove all routes or match any URL.
- **upstream** (string) _(optional)_: Absolute HTTP(S) replacement URL for GET/HEAD requests. URL allowlists and blocklists apply to this URL and every redirect. Mutually exclusive with body.

---

### `remove_network_mock`

**Description:** Remove network mocks matching the supplied stored route and/or resource type. Route patterns are compared exactly, not applied as wildcards to other patterns. Omit both filters to remove all mocks for the page. Removing the last mock restores the HTTP cache and stops interception. Changes are rejected during a performance trace. (requires flag: --categoryNetworkMocks=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **resourceType** (enum: "document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "prefetch", "eventsource", "manifest", "signedexchange", "ping", "cspviolationreport", "preflight", "fedcm", "other") _(optional)_: Restrict requests and stored mock filters to this resource type. Omit to inspect/remove all types or configure a mock for any type.
- **route** (string) _(optional)_: Absolute URLPattern, e.g. https://example.com/app.js or `*://*:*/app.js`. Use `*` for wildcards; omitted query strings match any query. Regex and `:name` groups are rejected. Inspection and removal compare the stored pattern exactly. Omit to inspect/remove all routes or match any URL.

---

## Extensions

> NOTE: The Extensions category is not active by default. Use the '--categoryExtensions' flag.

### `install_extension`

**Description:** Installs a Chrome extension from the given path. (requires flag: --categoryExtensions=true)

**Parameters:**

- **path** (string) **(required)**: Absolute path to the unpacked extension folder.

---

### `list_extensions`

**Description:** Lists the unpacked Chrome extensions loaded in the browser. This includes their name, ID, version, and enabled status. Extensions installed from the Chrome Web Store are not included. (requires flag: --categoryExtensions=true)

**Parameters:** None

---

### `reload_extension`

**Description:** Reloads an unpacked Chrome extension by its ID. (requires flag: --categoryExtensions=true)

**Parameters:**

- **id** (string) **(required)**: ID of the extension to reload.

---

### `trigger_extension_action`

**Description:** Triggers the default action of an extension by its ID. (requires flag: --categoryExtensions=true)

**Parameters:**

- **id** (string) **(required)**: ID of the extension to trigger the action for.

---

### `uninstall_extension`

**Description:** Uninstalls a Chrome extension by its ID. (requires flag: --categoryExtensions=true)

**Parameters:**

- **id** (string) **(required)**: ID of the extension to uninstall.

---

## Third-party

> NOTE: The Third-party category is not active by default. Use the '--categoryExperimentalThirdParty' flag.

### `execute_3p_developer_tool`

**Description:** Executes a third-party developer tool exposed by the page. (requires flag: --categoryExperimentalThirdParty=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **toolName** (string) **(required)**: The name of the tool to execute
- **params** (string) _(optional)_: The JSON-stringified parameters to pass to the tool

---

### `list_3p_developer_tools`

**Description:** Lists all third-party developer tools the page exposes for providing runtime information (including debugging WebMCP tools and tools exposed via the 'devtoolstooldiscovery' event).
Third-party developer tools can be called via the '[`execute_3p_developer_tool`](#execute_3p_developer_tool)()' MCP tool.
Alternatively, third-party developer tools exposed via the 'devtoolstooldiscovery' event can be executed by calling '[`evaluate_script`](#evaluate_script)' and adding the
following command to the script:
`window.__dtmcp.executeTool(toolName, params)`
This might be helpful when the third-party developer tools return non-serializable values or when composing
third-party developer tools with additional functionality. (requires flag: --categoryExperimentalThirdParty=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.

---

## WebMCP

> NOTE: The WebMCP category is not active by default. Use the '--categoryExperimentalWebmcp' flag.

### `execute_webmcp_tool`

**Description:** Executes a WebMCP tool exposed by the page (for debugging tools, use '[`execute_3p_developer_tool`](#execute_3p_developer_tool)'). (requires flag: --categoryExperimentalWebmcp=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.
- **toolName** (string) **(required)**: The name of the WebMCP tool to execute
- **input** (string) _(optional)_: The JSON-stringified parameters to pass to the WebMCP tool

---

### `list_webmcp_tools`

**Description:** Lists all WebMCP tools the page exposes (excluding debugging tools, which are exposed via '[`list_3p_developer_tools`](#list_3p_developer_tools)'). (requires flag: --categoryExperimentalWebmcp=true)

**Parameters:**

- **pageId** (number) **(required)**: Targets a specific page by ID.

---

## Progressive Web Apps

> NOTE: The Progressive Web Apps category is not active by default. Use the '--categoryPwa' flag.

### `get_os_app_state`

**Description:** Returns the OS integration state (badge count and registered file handlers) for an installed web app, identified by its manifest ID. (requires flag: --categoryPwa=true)

**Parameters:**

- **manifestId** (string) **(required)**: The manifest ID of the web app: the resolved `id` member of its manifest. If `id` is omitted, it defaults to the resolved `start_url` (e.g. "https://example.com/"). See https://w3c.github.io/manifest/#id-member.

---

### `install_pwa`

**Description:** Installs a Progressive Web App (PWA) identified by its manifest ID. This installs through the PWA CDP domain without a user gesture or install dialog. DevTools installs default to browser display mode. (requires flag: --categoryPwa=true)

**Parameters:**

- **installUrlOrBundleUrl** (string) **(required)**: The location of the app or bundle. For a normal site this is the page URL; for an Isolated Web App it can be a file:// or http(s):// signed web bundle.
- **manifestId** (string) **(required)**: The manifest ID of the web app: the resolved `id` member of its manifest. If `id` is omitted, it defaults to the resolved `start_url` (e.g. "https://example.com/"). See https://w3c.github.io/manifest/#id-member.
- **displayMode** (enum: "standalone", "browser") _(optional)_: Optional user display mode preference applied after install. "standalone" opens the app in its own window; "browser" opens it as a tab. Installs via the PWA CDP domain default to "browser" because they do not simulate the install dialog, so pass "standalone" to get an app-window experience.

---

### `launch_pwa`

**Description:** Launches an installed Progressive Web App using its saved display mode. Optionally opens a specific URL within the same app instead of the default start URL. (requires flag: --categoryPwa=true)

**Parameters:**

- **manifestId** (string) **(required)**: The manifest ID of the web app: the resolved `id` member of its manifest. If `id` is omitted, it defaults to the resolved `start_url` (e.g. "https://example.com/"). See https://w3c.github.io/manifest/#id-member.
- **url** (string) _(optional)_: Optional URL within the app to open instead of the default start URL.

---

### `uninstall_pwa`

**Description:** Uninstalls a Progressive Web App identified by its manifest ID and closes any open app windows. (requires flag: --categoryPwa=true)

**Parameters:**

- **manifestId** (string) **(required)**: The manifest ID of the web app: the resolved `id` member of its manifest. If `id` is omitted, it defaults to the resolved `start_url` (e.g. "https://example.com/"). See https://w3c.github.io/manifest/#id-member.

---

## WebAuthn

> NOTE: The WebAuthn category is not active by default. Use the '--categoryWebauthn' flag.

### `configure_webauthn`

**Description:** Adds a virtual WebAuthn authenticator to the page. Call this before the page calls navigator.credentials. It answers navigator.credentials.create() and get() and is removed when the page closes. Omitted parameters keep their current values. Changing protocol, transport, hasResidentKey or hasUserVerification replaces the authenticator and deletes its credentials. enabled=false ignores other parameters and removes all authenticators on the page. (requires flag: --categoryWebauthn=true)

**Parameters:**

- **enabled** (boolean) **(required)**: Set to false to remove all virtual authenticators from the page.
- **pageId** (number) **(required)**: Targets a specific page by ID.
- **hasResidentKey** (boolean) _(optional)_: Whether the authenticator can store discoverable credentials (passkeys). Default: true. u2f does not support it, so it is false for u2f.
- **hasUserVerification** (boolean) _(optional)_: Whether the authenticator supports user verification (PIN or biometrics). Default: true. u2f does not support it, so it is false for u2f.
- **isUserVerified** (boolean) _(optional)_: Whether user verification succeeds. Set to false to test a failed verification. Default: true.
- **protocol** (enum: "ctap2", "u2f") _(optional)_: The authenticator protocol. Default: ctap2.
- **transport** (enum: "internal", "usb", "nfc", "ble", "hybrid") _(optional)_: "internal" is a platform authenticator such as Touch ID or Windows Hello; the others are roaming security keys. Default: internal.

---
