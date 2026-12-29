// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {ElementHandle, KeyInput} from '../third_party/browser.js';
import {loadBrowser, zod} from '../third_party/index.js';
import type {TextSnapshotNode} from '../types.js';
import {parseKey, throwIfInvalidKey} from '../utils/keyboard.js';
import {logger} from '../utils/logger.js';
import {raceWithSignal} from '../utils/raceWithSignal.js';
import type {WaitForEventsResult} from '../utils/WaitForHelper.js';
import {zodTransform} from '../utils/zod.js';

import {ToolCategory} from './categories.js';
import {
  definePageTool,
  type ContextPage,
  type PageToolFactory,
} from './ToolDefinition.js';

const dblClickSchema = zod
  .boolean()
  .optional()
  .describe('Set to true for double clicks. Default is false.');

const buttonSchema = zod
  .enum(['left', 'right', 'middle'])
  .optional()
  .describe('The mouse button to press. Default is "left".');

function describeClick(
  button: 'left' | 'right' | 'middle',
  dblClick?: boolean,
): {noun: string; past: string} {
  const buttonPrefix = button === 'left' ? '' : `${button} `;
  const doublePrefix = dblClick ? 'double ' : '';
  return {
    noun: `${doublePrefix}${buttonPrefix}click`,
    past: `${doublePrefix}${buttonPrefix}clicked`,
  };
}

const includeSnapshotSchema = zod
  .boolean()
  .optional()
  .describe('Whether to include a snapshot in the response. Default is false.');

const submitKeySchema = zod
  .string()
  // An empty string means no submit key, as before.
  .transform(
    zodTransform((key): KeyInput | undefined =>
      key === '' ? undefined : throwIfInvalidKey(key),
    ),
  )
  .optional()
  .describe(
    'Optional key to press after typing. E.g., "Enter", "Tab", "Escape"',
  );

/**
 * Locator actions abort or time out while the page is blocked by a JavaScript
 * dialog, even though the action itself was dispatched and opened that dialog.
 * The open dialog is already reported in the response, so treat this as an
 * interruption instead of a failure.
 */
async function handleActionError(
  error: unknown,
  uid: string,
  page: ContextPage,
): Promise<void> {
  if (page.getDialog()) {
    logger?.('action interrupted by a dialog', error);
    return;
  }

  logger?.('failed to act using a locator', error);
  const {TimeoutError} = await loadBrowser();
  const reason =
    error instanceof TimeoutError
      ? 'The element did not become interactive within the configured timeout.'
      : error instanceof Error
        ? error.message
        : String(error);
  throw new Error(
    `Failed to interact with the element with uid ${uid}. ${reason}`,
    {
      cause: error,
    },
  );
}

/**
 * Runs raw mouse or keyboard input. Unlike locator actions, these CDP calls
 * take no AbortSignal and do not return while a JavaScript dialog is open, so
 * the action is raced against the signal that is aborted when a dialog opens.
 * Returns `undefined` if the action opened a dialog.
 */
async function waitForEventsAfterRawInput(
  page: ContextPage,
  action: () => Promise<void>,
): Promise<WaitForEventsResult | undefined> {
  try {
    return await page.waitForEventsAfterAction(signal =>
      raceWithSignal(action(), signal),
    );
  } catch (error) {
    if (!page.getDialog()) {
      throw error;
    }
    logger?.('action interrupted by a dialog', error);
    return undefined;
  }
}

async function selectNativeSelectOption(
  handle: ElementHandle<Element>,
  signal: AbortSignal,
): Promise<boolean> {
  using selectHandle = await handle.evaluateHandle(node => {
    if (!(node instanceof HTMLOptionElement)) {
      return null;
    }

    const select = node.closest('select');
    if (!select || select.multiple || select.disabled || node.disabled) {
      return null;
    }

    const parentElement = node.parentElement;
    if (
      parentElement instanceof HTMLOptGroupElement &&
      parentElement.disabled
    ) {
      return null;
    }

    return select;
  });

  using select = selectHandle.asElement() as ElementHandle<Element> | null;
  if (!select) {
    return false;
  }

  using valueHandle = await handle.getProperty('value');

  const value = await valueHandle.jsonValue();
  if (typeof value !== 'string') {
    return false;
  }
  await select.asLocator().fill(value, {signal});

  return true;
}

export const click: PageToolFactory = definePageTool(() => ({
  name: 'click',
  description: `Clicks on the provided element`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    uid: zod
      .string()
      .describe(
        'The uid of an element on the page from the page content snapshot',
      ),
    dblClick: dblClickSchema,
    button: buttonSchema,
    waitForNetworkIdle: zod
      .boolean()
      .optional()
      .describe(
        'If true, wait briefly for network activity triggered by the click to settle before returning. Default is false.',
      ),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const uid = request.params.uid;
    const button = request.params.button ?? 'left';
    const clickDescription = describeClick(button, request.params.dblClick);
    using handle = await request.page.getElementByUid(uid);
    const aXNode = request.page.getAXNodeByUid(uid);
    const shouldSelectNativeOption =
      !request.params.dblClick &&
      button === 'left' &&
      aXNode?.role === 'option';
    try {
      const result = await request.page.waitForEventsAfterAction(
        async signal => {
          if (
            !shouldSelectNativeOption ||
            !(await selectNativeSelectOption(handle, signal))
          ) {
            await handle.asLocator().click({
              button,
              count: request.params.dblClick ? 2 : 1,
              signal,
            });
          }
          if (request.params.waitForNetworkIdle) {
            try {
              await raceWithSignal(
                request.page.pptrPage.waitForNetworkIdle({
                  idleTime: 500,
                  timeout: request.page.pptrPage.getDefaultNavigationTimeout(),
                  signal,
                }),
                signal,
              );
            } catch (error) {
              if (signal.aborted) {
                throw error;
              }
              const {TimeoutError} = await loadBrowser();
              if (!(error instanceof TimeoutError)) {
                throw error;
              }
              // Best-effort wait; proceed if long-polling keeps connections open.
            }
          }
        },
      );
      response.appendResponseLine(
        `Successfully ${clickDescription.past} on the element`,
      );
      response.attachWaitForResult(result);
      if (request.params.includeSnapshot) {
        response.includeSnapshot();
      }
    } catch (error) {
      await handleActionError(error, uid, request.page);
      response.appendResponseLine(
        `The element was ${clickDescription.past} and it opened a dialog.`,
      );
    }
  },
}));

export const clickAt: PageToolFactory = definePageTool(() => ({
  name: 'click_at',
  description: `Clicks at the provided coordinates`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
    conditions: ['experimentalVision'],
  },
  schema: {
    x: zod.number().describe('The x coordinate'),
    y: zod.number().describe('The y coordinate'),
    dblClick: dblClickSchema,
    button: buttonSchema,
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const button = request.params.button ?? 'left';
    const clickDescription = describeClick(button, request.params.dblClick);
    const result = await waitForEventsAfterRawInput(page, async () => {
      await page.pptrPage.mouse.click(request.params.x, request.params.y, {
        button,
        count: request.params.dblClick ? 2 : 1,
      });
    });
    if (!result) {
      response.appendResponseLine(
        `The ${clickDescription.noun} at the coordinates opened a dialog.`,
      );
      return;
    }
    response.appendResponseLine(
      `Successfully ${clickDescription.past} at the coordinates`,
    );
    response.attachWaitForResult(result);
    if (request.params.includeSnapshot) {
      response.includeSnapshot();
    }
  },
}));

export const hover: PageToolFactory = definePageTool(() => ({
  name: 'hover',
  description: `Hover over the provided element`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    uid: zod
      .string()
      .describe(
        'The uid of an element on the page from the page content snapshot',
      ),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const uid = request.params.uid;
    using handle = await request.page.getElementByUid(uid);
    try {
      const result = await request.page.waitForEventsAfterAction(
        async signal => {
          await handle.asLocator().hover({signal});
        },
      );
      response.appendResponseLine(`Successfully hovered over the element`);
      response.attachWaitForResult(result);
      if (request.params.includeSnapshot) {
        response.includeSnapshot();
      }
    } catch (error) {
      await handleActionError(error, uid, request.page);
      response.appendResponseLine(
        `The element was hovered and it opened a dialog.`,
      );
    }
  },
}));

// The AXNode for an option doesn't contain its `value`. We set text content of the option as value.
// If the form is a combobox, we need to find the correct option by its text value.
// To do that, loop through the children while checking which child's text matches the requested value (requested value is actually the text content).
// When the correct option is found, use the element handle to get the real value.
async function selectOption(
  handle: ElementHandle,
  aXNode: TextSnapshotNode,
  value: string,
  signal: AbortSignal,
): Promise<void> {
  let optionFound = false;
  for (const child of aXNode.children) {
    if (child.role === 'option' && child.name === value && child.value) {
      optionFound = true;
      using childHandle = await raceWithSignal(child.elementHandle(), signal);
      if (childHandle) {
        using childValueHandle = await raceWithSignal(
          childHandle.getProperty('value'),
          signal,
        );

        const childValue = await raceWithSignal(
          childValueHandle.jsonValue(),
          signal,
        );
        if (typeof childValue === 'string') {
          await handle.asLocator().fill(childValue, {signal});
        }

        break;
      }
    }
  }
  if (!optionFound) {
    throw new Error(`Could not find option with text "${value}"`);
  }
}

function hasOptionChildren(aXNode: TextSnapshotNode): boolean {
  return aXNode.children.some(child => child.role === 'option');
}

/**
 * Fills one or more form elements and waits for resulting page events in a
 * single `waitForEventsAfterAction` call.
 * If an element opens a JavaScript dialog, returns the `interruptedUid` of that
 * element so the caller can report it without filling remaining elements.
 */
async function fillFormElements(
  elements: Array<{uid: string; value: string}>,
  page: ContextPage,
): Promise<{result?: WaitForEventsResult; interruptedUid?: string}> {
  let currentUid: string | undefined;
  try {
    const result = await page.waitForEventsAfterAction(async signal => {
      for (const {uid, value} of elements) {
        const previousUid = currentUid;
        currentUid = undefined;
        using handle = await raceWithSignal(
          page.getElementByUid(uid),
          signal,
        ).catch(error => {
          if (signal.aborted && previousUid) {
            currentUid = previousUid;
          }
          throw error;
        });
        currentUid = uid;
        const aXNode = page.getAXNodeByUid(uid);
        // We assume that combobox needs to be handled as select if it has
        // role='combobox' and option children.
        if (aXNode && aXNode.role === 'combobox' && hasOptionChildren(aXNode)) {
          await raceWithSignal(
            selectOption(handle, aXNode, value, signal),
            signal,
          );
        } else {
          const isToggle = await raceWithSignal(
            handle.evaluate(el => {
              if (el instanceof HTMLInputElement) {
                return el.type === 'checkbox' || el.type === 'radio';
              }
              const role = el.getAttribute('role');
              return (
                role === 'checkbox' || role === 'radio' || role === 'switch'
              );
            }),
            signal,
          );

          if (isToggle) {
            if (['true', 'false'].includes(value)) {
              await handle.asLocator().fill(value === 'true', {signal});
            } else {
              throw new Error(
                `Checkboxes, radio boxes and toggles require "true" or "false" value, but ${value} was used`,
              );
            }
          } else {
            // Increase timeout for longer input values.
            const timeoutPerChar = 10; // ms
            const fillTimeout =
              page.pptrPage.getDefaultTimeout() + value.length * timeoutPerChar;
            await handle
              .asLocator()
              .setTimeout(fillTimeout)
              .fill(value, {signal});
          }
        }
        signal.throwIfAborted();
      }
    });
    return {result};
  } catch (error) {
    if (!currentUid) {
      throw error;
    }
    await handleActionError(error, currentUid, page);
    return {interruptedUid: currentUid};
  }
}

export const fill: PageToolFactory = definePageTool(() => ({
  name: 'fill',
  description: `Type text into an input, text area or select an option from a <select> element.`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    uid: zod
      .string()
      .describe(
        'The uid of an element on the page from the page content snapshot',
      ),
    value: zod
      .string()
      .describe(
        'Value to fill in. Use visible option text for <select>, "HH:MM" (24-hour) for time inputs, "true"/"false" for checkboxes/toggles, and "true" for radio buttons.',
      ),
    submit: zod
      .boolean()
      .optional()
      .describe(
        'If true, press Enter after filling the element to submit the form or search. Default is false.',
      ),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const {result} = await fillFormElements(
      [{uid: request.params.uid, value: request.params.value}],
      request.page,
    );
    if (!result) {
      response.appendResponseLine(
        `The element was filled out and it opened a dialog.`,
      );
      return;
    }
    if (request.params.submit) {
      if (request.page.getDialog()) {
        response.appendResponseLine(
          `The element was filled out and it opened a dialog.`,
        );
        response.attachWaitForResult(result);
        return;
      }
      const submitResult = await waitForEventsAfterRawInput(
        request.page,
        async () => {
          await request.page.pptrPage.keyboard.press('Enter');
        },
      );
      if (!submitResult) {
        response.appendResponseLine(
          `The element was filled out and submitting opened a dialog.`,
        );
        response.attachWaitForResult(result);
        return;
      }
      const mergedResult: WaitForEventsResult = {};
      if (submitResult.navigatedToUrl !== undefined) {
        mergedResult.navigatedToUrl = submitResult.navigatedToUrl;
        mergedResult.sameDocument = Boolean(
          submitResult.sameDocument && result.sameDocument !== false,
        );
      } else if (result.navigatedToUrl !== undefined) {
        mergedResult.navigatedToUrl = result.navigatedToUrl;
        mergedResult.sameDocument = result.sameDocument;
      }
      if (result.openedPages?.size || submitResult.openedPages?.size) {
        mergedResult.openedPages = new Set([
          ...(result.openedPages ?? []),
          ...(submitResult.openedPages ?? []),
        ]);
      }
      if (result.dialogHandled || submitResult.dialogHandled) {
        mergedResult.dialogHandled = true;
      }
      if (request.page.getDialog()) {
        response.appendResponseLine(
          `The element was filled out and submitting opened a dialog.`,
        );
        response.attachWaitForResult(mergedResult);
        return;
      }
      response.appendResponseLine(
        `Successfully filled out and submitted the element`,
      );
      response.attachWaitForResult(mergedResult);
    } else {
      response.appendResponseLine(`Successfully filled out the element`);
      response.attachWaitForResult(result);
    }
    if (request.params.includeSnapshot) {
      response.includeSnapshot();
    }
  },
}));

export const typeText: PageToolFactory = definePageTool(() => ({
  name: 'type_text',
  description: `Type text using keyboard into a previously focused input`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    text: zod.string().describe('The text to type'),
    submitKey: submitKeySchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const submitKey = request.params.submitKey;
    const result = await waitForEventsAfterRawInput(page, async () => {
      await page.pptrPage.keyboard.type(request.params.text);
      if (submitKey) {
        await page.pptrPage.keyboard.press(submitKey);
      }
    });
    const typed = `"${request.params.text}${submitKey ? ` + ${submitKey}` : ''}"`;
    if (!result) {
      response.appendResponseLine(`Typing text ${typed} opened a dialog.`);
      return;
    }
    response.appendResponseLine(`Typed text ${typed}`);
    response.attachWaitForResult(result);
  },
}));

export const drag: PageToolFactory = definePageTool(() => ({
  name: 'drag',
  description: `Drag an element onto another element`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    from_uid: zod.string().describe('The uid of the element to drag'),
    to_uid: zod.string().describe('The uid of the element to drop into'),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    using fromHandle = await request.page.getElementByUid(
      request.params.from_uid,
    );
    using toHandle = await request.page.getElementByUid(request.params.to_uid);

    const result = await waitForEventsAfterRawInput(request.page, async () => {
      await fromHandle.drag(toHandle);
      await new Promise(resolve => setTimeout(resolve, 50));
      await toHandle.drop(fromHandle);
    });
    if (!result) {
      response.appendResponseLine(
        `The element was dragged and it opened a dialog.`,
      );
      return;
    }
    response.appendResponseLine(`Successfully dragged an element`);
    response.attachWaitForResult(result);
    if (request.params.includeSnapshot) {
      response.includeSnapshot();
    }
  },
}));

export const fillForm: PageToolFactory = definePageTool(() => ({
  name: 'fill_form',
  description: `Fill out multiple form elements (inputs, selects, checkboxes, radios) at once. ALWAYS prefer this tool over multiple individual 'fill' or 'click' calls when interacting with forms. It is significantly faster, more reliable, and reduces turn count. Example: Fill username, password, and check "Remember Me" in one call.`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    elements: zod
      .array(
        /* eslint-disable @devtools/enforce-zod-schema */
        zod
          .object({
            uid: zod.string().describe('The uid of the element to fill out'),
            value: zod
              .string()
              .describe(
                'Value for the element. Use visible option text for <select>, "HH:MM" (24-hour) for time inputs, "true"/"false" for checkboxes/toggles, and "true" for radio buttons.',
              ),
          })
          .describe('An element to fill out'),
        /* eslint-enable @devtools/enforce-zod-schema */
      )
      .describe('Elements from snapshot to fill out.'),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const {result, interruptedUid} = await fillFormElements(
      request.params.elements,
      request.page,
    );
    if (!result) {
      // The page is blocked by a dialog, so the remaining elements cannot be
      // filled out until it is handled.
      const hasRemainingElements =
        interruptedUid !== request.params.elements.at(-1)?.uid;
      response.appendResponseLine(
        `Filling out the element with uid ${interruptedUid} opened a dialog.${
          hasRemainingElements
            ? ' The remaining elements were not filled out.'
            : ''
        }`,
      );
      return;
    }
    response.appendResponseLine(`Successfully filled out the form`);
    response.attachWaitForResult(result);
    if (request.params.includeSnapshot) {
      response.includeSnapshot();
    }
  },
}));

export const uploadFile: PageToolFactory = definePageTool(() => ({
  name: 'upload_file',
  description: 'Upload a file through a provided element.',
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    uid: zod
      .string()
      .describe(
        'The uid of the file input element or an element that will open file chooser on the page from the page content snapshot',
      ),
    filePaths: zod
      .array(zod.string())
      .min(1)
      .describe(
        'One or more files paths to upload. File paths have to be local to the browser instance (not the MCP).',
      ),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  // We do not validate file paths for remote browser instances
  // because they are on the remote host and not accessed by the MCP server.
  verifyFilesSchema: {
    filePaths: {
      local: true,
      remote: false,
    },
  },
  handler: async (request, response) => {
    const {uid, filePaths} = request.params;
    using handle = (await request.page.getElementByUid(
      uid,
    )) as ElementHandle<HTMLInputElement>;

    let uploadAttempted = false;
    try {
      const result = await request.page.waitForEventsAfterAction(
        async signal => {
          try {
            uploadAttempted = true;
            await raceWithSignal(handle.uploadFile(...filePaths), signal);
          } catch (err) {
            if (signal.aborted || request.page.getDialog()) {
              throw err;
            }
            // Puppeteer rejects multiple files for any element without the
            // `multiple` property, including chooser-opening proxy elements. Only
            // rethrow for real file inputs; proxies fall through to the file
            // chooser, which enforces the limit on the input it opens.
            if (
              err instanceof Error &&
              err.message.includes('Multiple file uploads') &&
              (await handle.evaluate(
                el => el instanceof HTMLInputElement && el.type === 'file',
              ))
            ) {
              throw err;
            }
            // Some sites use a proxy element to trigger file upload instead of
            // a type=file element. In this case, we want to default to
            // Page.waitForFileChooser() and upload the file this way.
            uploadAttempted = false;
            let fileChooser;
            try {
              [fileChooser] = await Promise.all([
                raceWithSignal(
                  request.page.pptrPage.waitForFileChooser({
                    timeout: 3000,
                    signal,
                  }),
                  signal,
                ),
                handle.asLocator().click({signal}),
              ]);
            } catch (chooserErr) {
              if (signal.aborted || request.page.getDialog()) {
                throw chooserErr;
              }
              throw new Error(
                `Failed to upload file. The element could not accept the file directly, and clicking it did not trigger a file chooser.`,
              );
            }
            uploadAttempted = true;
            await raceWithSignal(fileChooser.accept(filePaths), signal);
          }
        },
      );
      response.attachWaitForResult(result);
      if (request.page.getDialog()) {
        response.appendResponseLine(
          `File uploaded from ${filePaths.join(', ')} and it opened a dialog.`,
        );
        return;
      }
      if (request.params.includeSnapshot) {
        response.includeSnapshot();
      }
      response.appendResponseLine(
        `File uploaded from ${filePaths.join(', ')}.`,
      );
    } catch (error) {
      if (request.page.getDialog()) {
        response.appendResponseLine(
          uploadAttempted
            ? `File uploaded from ${filePaths.join(', ')} and it opened a dialog.`
            : `The element was clicked to upload a file and it opened a dialog.`,
        );
        return;
      }
      throw error;
    }
  },
}));

export const pressKey: PageToolFactory = definePageTool(() => ({
  name: 'press_key',
  description: `Press a key or key combination. Use this when other input methods like fill() cannot be used (e.g., keyboard shortcuts, navigation keys, or special key combinations). Note: On macOS, native <select> elements cannot be operated with ArrowDown/Enter via press_key; use fill() on the combobox or click() on the option instead.`,
  annotations: {
    category: ToolCategory.INPUT,
    readOnlyHint: false,
  },
  schema: {
    key: zod
      .string()
      .transform(zodTransform(parseKey))
      .describe(
        'A key or a combination (e.g., "Enter", "Control+A", "Control++", "Control+Shift+R"). Modifiers: Control, Shift, Alt, Meta',
      ),
    includeSnapshot: includeSnapshotSchema,
  },
  blockedByDialog: true,
  concurrency: 'page',
  verifyFilesSchema: {},
  handler: async (request, response) => {
    const page = request.page;
    const [key, ...modifiers] = request.params.key;

    const result = await waitForEventsAfterRawInput(page, async () => {
      const heldModifiers: KeyInput[] = [];
      try {
        for (const modifier of modifiers) {
          await page.pptrPage.keyboard.down(modifier);
          heldModifiers.push(modifier);
        }
        await page.pptrPage.keyboard.press(key);
      } finally {
        // Release every modifier that was successfully pressed, even if a
        // later key event throws. Otherwise a failed press leaves modifiers
        // logically held down in the browser (see #2309).
        for (const modifier of heldModifiers.toReversed()) {
          await page.pptrPage.keyboard.up(modifier);
        }
      }
    });

    const keys = [...modifiers, key].join('+');
    if (!result) {
      response.appendResponseLine(`Pressing the key ${keys} opened a dialog.`);
      return;
    }
    response.appendResponseLine(`Successfully pressed key: ${keys}`);
    response.attachWaitForResult(result);
    if (request.params.includeSnapshot) {
      response.includeSnapshot();
    }
  },
}));
