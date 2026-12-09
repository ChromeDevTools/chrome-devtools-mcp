// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

export type ReleaseBump = 'major' | 'minor' | 'patch';

export interface GenericExtraFile {
  type: 'generic';
  path: string;
}

export interface JsonExtraFile {
  type: 'json';
  path: string;
  jsonpath: string;
}

export type ExtraFileConfig = GenericExtraFile | JsonExtraFile;

export interface RawCommit {
  sha: string;
  subject: string;
}

export interface ReleaseOptions {
  bump: ReleaseBump;
  projectRoot: string;
  dryRun: boolean;
}

export interface ReleaseResult {
  previousVersion: string;
  nextVersion: string;
  baseCommit?: string;
  updatedFiles: string[];
  changelogSection: string;
  commitTitle: string;
}

export interface MirrorCommit {
  sha: string;
  subject: string;
  gitOriginRevId?: string;
}

export interface TagReleaseResult {
  tagName: string;
  commit: MirrorCommit;
}
