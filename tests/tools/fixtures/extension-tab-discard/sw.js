// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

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
