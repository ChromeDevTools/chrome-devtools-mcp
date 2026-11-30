---
name: chrome-devtools-cli
description: Use this skill to write shell scripts or run shell commands to automate tasks in the browser or otherwise use Chrome DevTools via CLI.
---

The `chrome-devtools-mcp` CLI lets you interact with the browser from your terminal.

## Setup

_First time using the CLI? See [references/installation.md](references/installation.md). Installation is a one-time prerequisite and is not part of the regular workflow._

## AI Workflow

1. **Execute**: Run tools directly. If you do not know the target page ID, run `chrome-devtools list_pages`. The background daemon starts implicitly; do not run `start`/`status`/`stop` before each use.
2. **Inspect**: Use `chrome-devtools take_snapshot <pageId>` to get element `<uid>`s.
3. **Act**: Use `chrome-devtools click <pageId> <uid>`, `chrome-devtools fill <pageId> <uid> <value>`, etc. Browser state persists across commands.

Snapshot example:

```
uid=1_0 RootWebArea "Example Domain" url="https://example.com/"
  uid=1_1 heading "Example Domain" level="1"
```

## Command Usage & Permissions

```sh
chrome-devtools <tool> [arguments] [flags]
```

- Required arguments are positional; optional arguments use `--flag`. Run `chrome-devtools <tool> --help` for full options.
- Output defaults to Markdown text; pass `--output-format=json` for structured JSON. Commands exit non-zero on tool errors, so `&&` chains fail fast.
- By default, the CLI has full filesystem access (`--allowUnrestrictedPaths=true`) for `--filePath`, `--outputDirPath`, and `upload_file`. Pass `--allowUnrestrictedPaths=false` on `start` to restrict file access to the OS temp directory.

## Core Commands

```bash
# Navigation & pages
chrome-devtools list_pages
chrome-devtools new_page "https://example.com" # --background true --isolatedContext "ctx"
chrome-devtools navigate_page 1 --url "https://example.com" # --type "reload"|"back" --ignoreCache true
chrome-devtools select_page 1 # --bringToFront true
chrome-devtools close_page 1

# Input automation (<uid> from take_snapshot; most accept --includeSnapshot true)
chrome-devtools take_snapshot 1 # --verbose true --filePath "s.txt"
chrome-devtools click 1 "uid" # --dblClick true
chrome-devtools fill 1 "uid" "text" # input, textarea, or select option
chrome-devtools press_key 1 "Enter" # or key combos like "Control+A"
chrome-devtools type_text 1 "hello" # --submitKey "Enter"
chrome-devtools hover 1 "uid"
chrome-devtools drag 1 "src_uid" "dst_uid"
chrome-devtools handle_dialog 1 accept # or dismiss --promptText "hi"
chrome-devtools upload_file 1 "uid" "file.txt"
chrome-devtools wait_for 1 --text "Done" # --visible true --timeout 5000

# Everyday debugging & inspection
chrome-devtools evaluate_script "() => document.title" --pageId 1 # --args 1_4 | --sourcePath file.js --format script
chrome-devtools list_console_messages 1 # --types error --pageSize 20 --pageIdx 0
chrome-devtools get_console_message 1 1
chrome-devtools list_network_requests 1 # --resourceTypes fetch --pageSize 50 --pageIdx 0
chrome-devtools get_network_request 1 --reqid 1
chrome-devtools get_css_styles 1 "1_4" # --pageSize 20 --pageIdx 0
chrome-devtools take_screenshot 1 # --fullPage true --uid "1_4" --filePath "s.png"

# Service management (only when changing startup flags or isolating sessions)
chrome-devtools start --headless=false
chrome-devtools start --sessionId=<uuid> # pass the same --sessionId to every command
chrome-devtools status
chrome-devtools stop
```

## Reference Guides

Load on demand when you need specialized commands:

- [references/debugging-and-network.md](references/debugging-and-network.md): Network mocking, request/response body exports, logpoints, Lighthouse audits, screencasts, and detailed debugging flags.
- [references/performance-and-memory.md](references/performance-and-memory.md): Performance traces & insights, heap snapshots, and `--memoryDebugging=true` analysis commands.
- [references/emulation-extensions-and-pwa.md](references/emulation-extensions-and-pwa.md): Device/network/CPU emulation, viewport resizing, Chrome extensions, PWAs, and experimental tools (`click_at`, WebMCP, 3P developer tools).
- [references/installation.md](references/installation.md): One-time installation and troubleshooting.
