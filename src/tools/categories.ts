// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

export enum ToolCategory {
  INPUT = 'input',
  NAVIGATION = 'navigation',
  EMULATION = 'emulation',
  PERFORMANCE = 'performance',
  NETWORK = 'network',
  NETWORK_MOCKS = 'networkMocks',
  DEBUGGING = 'debugging',
  EXTENSIONS = 'extensions',
  THIRD_PARTY = 'experimentalThirdParty',
  MEMORY = 'memory',
  WEBMCP = 'experimentalWebmcp',
  PWA = 'pwa',
  WEBAUTHN = 'webauthn',
}

export const labels: Record<ToolCategory, string> = {
  [ToolCategory.INPUT]: 'Input automation',
  [ToolCategory.NAVIGATION]: 'Navigation automation',
  [ToolCategory.EMULATION]: 'Emulation',
  [ToolCategory.PERFORMANCE]: 'Performance',
  [ToolCategory.NETWORK]: 'Network',
  [ToolCategory.NETWORK_MOCKS]: 'Network mocks',
  [ToolCategory.DEBUGGING]: 'Debugging',
  [ToolCategory.EXTENSIONS]: 'Extensions',
  [ToolCategory.THIRD_PARTY]: 'Third-party',
  [ToolCategory.MEMORY]: 'Memory',
  [ToolCategory.WEBMCP]: 'WebMCP',
  [ToolCategory.PWA]: 'Progressive Web Apps',
  [ToolCategory.WEBAUTHN]: 'WebAuthn',
};
