/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

async function postJson(url, payload) {
  await fetch(url, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

function runAndReport(callbackUrl, delayMs, task) {
  setTimeout(async () => {
    try {
      const count = await task();
      await postJson(callbackUrl, {count});
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await postJson(callbackUrl, {error});
    }
  }, delayMs);
}

async function discardTabWithRetry(tabId, label = '', timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const result = await chrome.tabs.discard(tabId);
    if (result) {
      return result;
    }
    if (Date.now() >= deadline) {
      const suffix = label ? ` (${label})` : '';
      throw new Error(`Could not discard tab ${tabId}${suffix}`);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

globalThis.discardBackgroundTabs = async urlMatch => {
  const tabs = await chrome.tabs.query({});
  let discarded = 0;
  for (const tab of tabs) {
    if (tab.active || tab.id === undefined) {
      continue;
    }
    const tabUrl = tab.url || tab.pendingUrl || '';
    if (!tabUrl.includes(urlMatch)) {
      continue;
    }
    await discardTabWithRetry(tab.id, tabUrl);
    discarded++;
  }
  return discarded;
};

globalThis.scheduleDiscardBackgroundTabs = (
  urlMatch,
  doneUrl,
  delayMs = 200,
) => {
  runAndReport(doneUrl, delayMs, () =>
    globalThis.discardBackgroundTabs(urlMatch),
  );
};

function waitForTabComplete(tabId, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };
    const finish = err => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };
    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };
    const onRemoved = removedTabId => {
      if (removedTabId === tabId) {
        finish(new Error(`Tab ${tabId} was closed before completing load`));
      }
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(
      tab => {
        if (tab.status === 'complete') {
          finish();
        }
      },
      err => {
        finish(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

globalThis.scheduleOpenAndDiscardTabs = (
  url,
  backgroundTabCount,
  callbackUrl,
  options = {},
) => {
  const delayMs = options.delayMs ?? 200;
  const concurrency = Math.max(1, options.concurrency ?? 5);
  const loadTimeoutMs = options.loadTimeoutMs ?? 10_000;

  runAndReport(callbackUrl, delayMs, async () => {
    let nextIndex = 0;
    let discarded = 0;

    const workerLoop = async () => {
      while (nextIndex < backgroundTabCount) {
        const tabIndex = ++nextIndex;
        const tabUrl = url.replaceAll('{i}', String(tabIndex));
        const tab = await chrome.tabs.create({url: tabUrl, active: false});
        if (tab.id === undefined) {
          throw new Error('Created tab has no id');
        }
        if (tab.status !== 'complete') {
          await waitForTabComplete(tab.id, loadTimeoutMs);
        }
        await discardTabWithRetry(tab.id, tabUrl);
        discarded++;
        if (discarded % 10 === 0 || discarded === backgroundTabCount) {
          await postJson(callbackUrl, {
            progress: discarded,
            total: backgroundTabCount,
          });
        }
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, backgroundTabCount); i++) {
      workers.push(workerLoop());
    }
    await Promise.all(workers);
    return discarded;
  });
};
