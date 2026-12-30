// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';
import sinon from 'sinon';

import {createTargetUniverse} from '../../src/devtools/DevtoolsUtils.js';
import {DevTools} from '../../src/third_party/browser.js';
import {serverHooks} from '../server.js';
import {html, withBrowser} from '../utils.js';

describe('createTargetUniverse', () => {
  const server = serverHooks();

  it('works with a real browser', async () => {
    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );

      assert.notStrictEqual(targetUniverse, null);
    });
  });

  it('ignores pauses', async () => {
    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );
      assert.ok(targetUniverse);
      const model = targetUniverse.target.model(DevTools.DebuggerModel);
      assert.ok(model);

      const pausedSpy = sinon.stub();
      model.addEventListener('DebuggerPaused' as any, pausedSpy); // eslint-disable-line

      const result = await page.evaluate('debugger; 1 + 1');
      assert.strictEqual(result, 2);

      sinon.assert.notCalled(pausedSpy);
    });
  });

  it('ignores pauses during navigation', async () => {
    server.addHtmlRoute(
      '/debugger',
      html`<script>
          debugger;
        </script>
        <h1>Loaded</h1>`,
    );

    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );
      assert.ok(targetUniverse);

      await page.goto(server.getRoute('/debugger'));
      const text = await page.$eval('h1', el => el.textContent);
      assert.strictEqual(text, 'Loaded');
    });
  });

  it('disables network domain', async () => {
    server.addHtmlRoute('/test', html`<div>Test</div>`);

    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );
      assert.ok(targetUniverse);

      const networkManager = targetUniverse.target.model(
        DevTools.NetworkManager.NetworkManager,
      );
      assert.ok(networkManager);

      const requestStartedSpy = sinon.stub();
      networkManager.addEventListener(
        DevTools.NetworkManager.Events.RequestStarted,
        requestStartedSpy,
      );

      await page.goto(server.getRoute('/test'));

      sinon.assert.notCalled(requestStartedSpy);
    });
  });

  it('does not replay retained Audits issues', async () => {
    server.addHtmlRoute('/audits', html`<div>Audits</div>`);

    await withBrowser(async (browser, page) => {
      await page.goto(server.getRoute('/audits'));

      const auditsSession = await page.createCDPSession();
      await auditsSession.send('Audits.enable');

      const backlogCreated = Promise.withResolvers<void>();
      let performanceIssueCount = 0;
      auditsSession.on('Audits.issueAdded', event => {
        if (
          event.issue.code === 'PerformanceIssue' &&
          event.issue.details.performanceIssueDetails?.performanceIssueType ===
            'DocumentCookie'
        ) {
          performanceIssueCount++;
          if (performanceIssueCount === 500) {
            backlogCreated.resolve();
          }
        }
      });

      await page.evaluate(() => {
        document.cookie = 'test=value';
        for (let i = 0; i < 500; i++) {
          void document.cookie;
        }
      });

      await backlogCreated.promise;
      assert.strictEqual(performanceIssueCount, 500);
      await auditsSession.detach();

      const warnStub = sinon.stub(console, 'warn');
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );

      assert.ok(targetUniverse.target.model(DevTools.DebuggerModel));
      assert.strictEqual(await page.evaluate('1 + 1'), 2);
      await targetUniverse.session.send('Runtime.evaluate', {
        expression: '1 + 1',
      });
      sinon.assert.neverCalledWithMatch(
        warnStub,
        'No handler registered for issue code PerformanceIssue',
      );
    });
  });

  it('enables source maps by default', async () => {
    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
      );
      assert.ok(targetUniverse);

      assert.strictEqual(
        targetUniverse.universe.settings
          .resolve(DevTools.SDKSettings.jsSourceMapsEnabledSettingDescriptor)
          .get(),
        true,
      );
      assert.strictEqual(
        targetUniverse.universe.settings
          .resolve(DevTools.SDKSettings.cssSourceMapsEnabledSettingDescriptor)
          .get(),
        true,
      );
    });
  });

  it('disables source maps when sourceMaps is false', async () => {
    await withBrowser(async (browser, page) => {
      const targetUniverse = await createTargetUniverse(
        await page.createCDPSession(),
        {sourceMaps: false},
      );
      assert.ok(targetUniverse);

      assert.strictEqual(
        targetUniverse.universe.settings
          .resolve(DevTools.SDKSettings.jsSourceMapsEnabledSettingDescriptor)
          .get(),
        false,
      );
      assert.strictEqual(
        targetUniverse.universe.settings
          .resolve(DevTools.SDKSettings.cssSourceMapsEnabledSettingDescriptor)
          .get(),
        false,
      );
    });
  });
});
