# `for_agents` (`chrome-devtools-mcp`)

This directory contains the `chrome-devtools-mcp` MCP server and CLI inside
`devtools-frontend`. Changes land via Chromium Gerrit and are mirrored to
GitHub (`ChromeDevTools/chrome-devtools-mcp`) by Copybara.

## Commands

Run `npm run <script>` commands **from the `for_agents/` directory**. Run `./dt`
and `git cl` commands **from the `devtools-frontend` repository root**.

- **Build & typecheck**: `npm run build` (runs `autoninja -C ../out/Default for_agents`).
  Update the relevant `BUILD.gn` under `src/` or `tests/` whenever adding,
  renaming, or removing `.ts` files.
- **Run all tests**: `npm run test` (or `./dt test for_agents` from the repo
  root).
- **Run co-located unit tests only**: `npm run test src/` (or
  `./dt test for_agents/src` from the repo root).
- **Run a single test file**: `npm run test src/formatters/WebAuthnFormatter.test.ts`
  or `npm run test tests/e2e/browser-context.test.ts` (or `./dt test for_agents/...`
  from the repo root).
- **Lint & format (autofix)**: `npm run format` (runs root ESLint via
  `../scripts/lint/run_lint_check.mjs` and Prettier; you can also run
  `./dt lint for_agents` from the repo root for ESLint).
- **Lint & format (check only)**: `npm run check-format`. `PRESUBMIT.py` runs
  both ESLint (via `CheckDevToolsLint`) and `for_agents` Prettier automatically
  on `for_agents/` changes (`git cl presubmit -u --force` from the repo root).
- **Regenerate docs / CLI / metrics**: `npm run gen` after changing a tool
  schema, tool description, or CLI option; commit the generated files.
- **Update npm dependencies**: `for_agents/node_modules/` is a pinned GCS
  archive. Use `./dt install-deps --target for_agents --upload` from the repo
  root instead of bare `npm install` so `DEPS` is updated alongside
  `for_agents/package.json` and `for_agents/package-lock.json`.

## Architecture & Third-Party Bundles

- **Layering**: Keep page logic in `McpPage`, context logic in `McpContext`, and
  formatting in `src/formatters/*`. `McpResponse` must not resolve pages or
  workers. New formatter classes expose `toJSON()` and `toString()`, with
  `toString()` using the `toJSON()` output.
- **Upstream ownership**: If Puppeteer or `devtools-frontend` owns a bug, fix it
  there instead of copying or re-implementing it here. Import Puppeteer
  internals only through `src/third_party/`.
- **Light vs. heavy bundles**:
  - `src/third_party/index.ts` is the light bundle loaded at startup (MCP SDK,
    `zod`, `ajv`).
  - `src/third_party/browser.ts` is the heavy bundle (Puppeteer,
    `@puppeteer/browsers`, DevTools frontend) loaded lazily when a tool needs
    it.
  - `import type` from `browser.js` is allowed anywhere.
  - Startup and registration modules (`src/index.ts`, `src/BrowserManager.ts`,
    `src/processors/HeapSnapshotManager.ts`, `src/ToolHandler.ts`, `src/bin/`,
    `src/daemon/`, `src/tools/`, `src/config/`, `src/telemetry/`) must not
    import values from `browser.js` (and `src/index.ts` must not import values
    from `./McpContext.js`), enforced by `@typescript-eslint/no-restricted-imports`
    in the root `eslint.config.mjs`. Load browser dependencies via `await loadBrowser()`,
    dynamic `import()`, or page/context objects.
  - Classes checked with `instanceof` (for example `TimeoutError`) come only
    from `browser.js`; never re-export them from `index.ts`.

## TypeScript & Design Rules

- Use the Chromium BSD-3-Clause copyright header with the current year (2026) on
  all source files.
- Do not use `any`, `as` type casts, `!` non-null assertions, or
  `@ts-ignore` / `@ts-nocheck` / `@ts-expect-error`.
- Prefer `for..of` over `forEach`.
- Do not add redundant runtime type checks on statically typed values, or
  optional chaining / `??` on non-optional types.
- Functions with three or more optional parameters should take an options object
  rather than positional `undefined` placeholders.
- Declare each default value in one place, and encode invalid flag/option
  combinations in the type system where possible.
- Put parameter validation in the Zod schema (`refine`, `coerce`,
  `Number.isInteger` + range checks for CDP integers) so validation runs before
  handlers mutate state.
- Do not add public methods solely for tests; place shared helpers in
  `src/utils/*`.

## Correctness & Security Invariants

- **No secrets in logs**: Redact headers, URL userinfo, and query strings in
  every log line, including process startup arguments.
- **Path validation**: Validate filesystem path parameters with `validatePath()`
  even when the value parses as a URL.
- **Unicode-safe truncation**: Use `Intl.Segmenter` graphemes, not
  `string.slice`.
- **Filesystem races**: Handle races with `fs.rmSync(path, {force: true})` or
  `try/catch`, not `existsSync` followed by an unguarded call.
- **Resource & listener cleanup**: `dispose()` must release every created
  resource and tolerate already-closed objects. Remove per-action event
  listeners when the action ends.
- **Async & concurrency safety**: Serialize concurrent callbacks/watchers. Avoid
  synchronous process spawns or blocking calls in hot paths or polling loops.
  Check that the target (browser, page, config) is still current when a
  timed-out async call resumes, and restore state on failed external calls.
- **Page tools & reloads**: Keep shared page behavior working for both
  `defineTool` and `definePageTool`. Refresh cached page-side state before use
  since pages can reload between tool calls.
- **Errors**: Name the failed condition and include relevant values (pid,
  timeout, URL, parameter name). Preserve content when formatting thrown
  non-`Error` values.

## Testing Rules

- **Co-locate unit tests in `src/`**: Place pure unit tests (`Foo.test.ts`, and
  `Foo.test.js.snapshot` when using snapshots) next to the source file they
  test under `src/`. Add them to a `for_agents_test_module("unittests")` target
  in that directory's `BUILD.gn` (list `.snapshot` files in `data`), and add
  the target to `group("unittests")` in `src/BUILD.gn`. Place end-to-end and
  integration tests under `tests/e2e/` using descriptive kebab-case filenames
  that reflect the E2E behavior under test (not source-file names). Keep shared
  test helpers (`mocks.ts`, `utils.ts`, `setup.ts`, `run-tests.ts`) and
  test-runner/package checks under `tests/`. `package.json` `"files"` excludes
  `*.test.js` and `*.test.js.snapshot` from npm, verified by
  `npm run verify-npm-package`.
- **Prefer mock-based unit tests over real-browser tests**: Do not use
  `withMcpContext` or launch a real browser unless the test genuinely requires
  live CDP events, browser lifecycle, or secondary sessions. Keep at most one
  slow end-to-end run per scenario, filter `favicon.ico` when counting requests,
  wait on the session/result under test (not a new `createCDPSession()`), and
  bound awaited events with timeouts (poll instead of fixed sleeps).
- **Tool handler tests (`src/tools/*.test.ts`)**: Verify parameter
  parsing/validation and exact calls on `page`, `context`, or `response`. Do not
  reimplement business logic or state tracking inside mocks.
- **Core class tests (e.g. `src/McpPage.test.ts`)**: Instantiate the real
  class with mocked dependencies (for example `createMockPuppeteerPage()`).
- **Centralized mocks (`tests/mocks.ts`)**: Keep reusable generic mock factories
  in `tests/mocks.ts` and import directly from there (do not re-export from
  `tests/utils.ts`). Use `sinon.createStubInstance(Class)` and
  `sinon.SinonStubbedInstance<Class>` (no hand-rolled fixtures or
  `as unknown as`). Use `createHandlerMocks()` for tool handlers. Use `mock`
  (not `fake`) in names, name mocked Puppeteer pages `pptrPage`, and omit mock
  options equal to defaults.
- **Assertions**: Use `sinon.assert.calledOnceWithExactly`,
  `sinon.assert.calledWithExactly(stub.secondCall, ...)`, and
  `sinon.assert.notCalled` rather than `assert.ok(stub.calledOnce)` or inspecting
  `firstCall.args`. Use `assert.ok(value)` instead of `if (value) { assert... }`.
  Assert derived options and untaken branches.
- **Cleanup, timers, and isolation**:
  - `tests/setup.ts` runs `sinon.restore()` after every test; do not add
    `afterEach(() => sinon.restore())`.
  - Always pass an explicit `toFake` list without `nextTick` to
    `sinon.useFakeTimers({toFake: [...]})`; faking `nextTick` deadlocks the
    `node:test` IPC reporter.
  - Use `using dir = createTempDir(...)` from `tests/utils.ts` instead of
    `fs.mkdtemp`.
  - Never read the developer's home directory or call `process.exit` in tests
    (stub locators and pass `exitProcess = false`).
- **Style**: Avoid redundant comments on self-describing tests.

## Pre-submit Checklist

1. Keep the CL focused on one change; update the relevant `BUILD.gn` under
   `src/` or `tests/` for added, renamed, or removed `.ts` files.
2. Run `npm run gen` (from `for_agents/`) if any tool schema, tool description,
   or CLI option changed, and include the generated files.
3. Run `npm run format` (from `for_agents/`) so ESLint and Prettier pass.
4. Run `npm run test` (from `for_agents/`) or `./dt test for_agents` (from the
   repo root).
5. Run `git cl presubmit -u --force` (and commit-mode `git cl presubmit --force`
   after committing, since `-u` skips commit-only checks such as
   `CheckForAgentsLicenseOnCommit` and `CheckBugAssociationOnCommit`) from the
   repo root.
6. Ensure the CL description matches the shipped diff and lists user-visible
   behavior changes.
