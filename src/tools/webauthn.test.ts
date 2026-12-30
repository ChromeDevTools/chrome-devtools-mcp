// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {describe, it} from 'node:test';
import sinon from 'sinon';

import {createHandlerMocks} from '../../tests/mocks.js';

import type {
  WebAuthnAuthenticatorConfig,
  WebAuthnAuthenticatorState,
} from './ToolDefinition.js';
import {configureWebAuthn} from './webauthn.js';

describe('configure_webauthn', () => {
  it('applies the parameters and attaches the result', async () => {
    const {page, context, response, args} = createHandlerMocks();
    const state: WebAuthnAuthenticatorState = {
      protocol: 'ctap2',
      transport: 'usb',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: false,
      credentials: [],
    };
    page.configureWebAuthn.resolves(state);
    const params: WebAuthnAuthenticatorConfig = {
      enabled: true,
      transport: 'usb',
      isUserVerified: false,
    };

    await configureWebAuthn(args).handler(
      {params: {...params}, page},
      response,
      context,
    );

    sinon.assert.calledOnceWithExactly(page.configureWebAuthn, params);
    sinon.assert.calledOnceWithExactly(
      response.attachWebAuthnAuthenticator,
      state,
    );
  });
});
