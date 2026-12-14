// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

interface ScreenshotData {
  html: string;
}

export const screenshots: Record<string, ScreenshotData> = {
  basic: {
    html: '<div>Hello MCP</div>',
  },
  viewportOverflow: {
    html: '<div style="height: 120vh; background-color: rebeccapurple;">View Port overflow</div>',
  },
  button: {
    html: '<button>I am button click me</button>',
  },
};
