/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT_DIR = process.cwd();
// Calibrated for MWG 1.0 StaticEmbedder (int8-quantized Gemini embeddings + BM25 RRF),
// where generic web-dev queries cluster around 0.80-0.87 cosine similarity.
const MIN_SIMILARITY = 0.875;
const MAX_GUIDES_PER_ITEM = 1;
const MAX_QUERY_CHARS = 180;

const DEVTOOLS_DESCRIPTIONS_REL_DIR =
  'third_party/devtools-frontend/front_end/models/issues_manager/descriptions';

const LIGHTHOUSE_AUDIT_DENYLIST = new Set<string>([
  // Diagnostic / informational / meta audits
  'document-title',
  'screenshot-thumbnails',
  'final-screenshot',
  'script-treemap-data',
  'metrics',
  'diagnostics',
  'network-requests',
  'network-rtt',
  'network-server-latency',
  'main-thread-tasks',
  'resource-summary',
  'user-timings',
  // Noisy or non-matching audits (precision over recall)
  'aria-input-field-name',
  'aria-tooltip-name',
  'aria-valid-attr-value',
  'deprecations',
  'doctype',
  'input-button-name',
  'input-image-alt',
  'inspector-issues',
  'layout-shifts',
  'listitem',
  'meta-refresh',
  'meta-viewport',
  'structured-data',
  'td-has-header',
  'td-headers-attr',
  'unused-css-rules',
]);

const LIGHTHOUSE_AUDIT_OVERRIDES: Readonly<Record<string, readonly string[]>> =
  {
    'autocomplete-valid': ['autofill-sign-in-form'],
    'bf-cache': ['performance'],
    'bootup-time': ['identify-heavy-scripts'],
    'color-contrast': ['color'],
    'csp-xss': ['security'],
    'has-hsts': ['security'],
    'image-size-responsive': ['responsive-design'],
    label: ['forms'],
    'long-tasks': ['break-up-long-tasks'],
    'non-composited-animations': ['motion'],
    'origin-isolation': ['security'],
    'target-size': ['accessibility'],
    'third-party-cookies': ['privacy'],
    'trusted-types-xss': ['trusted-types'],
    'unsized-images': ['responsive-design'],
    'webmcp-form-coverage': ['agentic-forms'],
    'webmcp-registered-tools': ['agentic-javascript-tools'],
    'webmcp-schema-validity': ['webmcp'],
  };

const DEVTOOLS_ISSUE_DENYLIST = new Set<string>([
  'mock.md',
  // Noisy or narrow browser diagnostics without a direct MWG guide
  'bounceTrackingMitigations.md',
  'clientHintMetaTagModifiedHTML.md',
  'CoepCoopSandboxedIframeCannotNavigateToCoopPage.md',
  'CompatibilityModeQuirks.md',
  'cookieCrossSiteRedirectDowngrade.md',
  'corsDisabledScheme.md',
  'corsDisallowedByMode.md',
  'corsNoCorsRedirectModeNotFollow.md',
  'corsRedirectContainsCredentials.md',
  'emailVerificationRequestTokenVerificationSdJwtUnsupportedHeaderAlg.md',
  'federatedAuthUserInfoRequestNoAccountSharingPermission.md',
  'genericBackUINavigationWouldSkipAd.md',
  'genericNavigationEntryMarkedSkippable.md',
  'heavyAd.md',
  'permissionElementActivationDisabled.md',
  'permissionElementFontSizeTooLarge.md',
  'permissionElementFontSizeTooSmall.md',
  'permissionElementInsetBoxShadowUnsupported.md',
  'permissionElementInvalidDisplayStyle.md',
  'permissionElementInvalidTypeActivation.md',
  'permissionElementNonOpaqueColor.md',
  'permissionElementPaddingBottomUnsupported.md',
  'permissionElementPaddingRightUnsupported.md',
  'permissionElementSecurityChecksFailed.md',
  'propertyRuleInvalidNameIssue.md',
  'selectElementAccessibilityDisallowedOptGroupChild.md',
  'selectElementAccessibilityDisallowedSelectChild.md',
  'selectElementAccessibilityInteractiveContentAttributesSelectDescendant.md',
  'selectElementAccessibilityInteractiveContentOptionChild.md',
  'selectElementAccessibilityNonPhrasingContentOptionChild.md',
  'sriSignatureHeaderValueIsIncorrectLength.md',
  'sriValidationFailedInvalidLength.md',
  'sriValidationFailedSignatureMismatch.md',
  'summaryElementAccessibilityInteractiveContentSummaryDescendant.md',
]);

const DEVTOOLS_ISSUE_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  'CoepCorpNotSameOrigin.md': ['security'],
  'CoepCorpNotSameOriginAfterDefaultedToSameOriginByCoep.md': ['security'],
  'CoepCorpNotSameSite.md': ['security'],
  'connectionAllowlistInvalidHeader.md': ['restrict-outbound-connections'],
  'cookieExcludeThirdPartyPhaseoutRead.md': ['privacy'],
  'cookieExcludeThirdPartyPhaseoutSet.md': ['privacy'],
  'corsAllowCredentialsRequired.md': ['security'],
  'corsInvalidHeaderValues.md': ['security'],
  'corsLocalNetworkAccessPermissionDenied.md': ['local-network-access'],
  'corsMethodDisallowedByPreflightResponse.md': ['security'],
  'corsWildcardOriginNotAllowed.md': ['security'],
  'cspEvalViolation.md': ['security'],
  'cspInlineViolation.md': ['security'],
  'cspTrustedTypesPolicyViolation.md': ['trusted-types'],
  'cspTrustedTypesSinkViolation.md': ['trusted-types'],
  'cspURLViolation.md': ['security'],
  'genericFormAutocompleteAttributeEmptyError.md': ['autofill-sign-in-form'],
  'genericFormInputHasWrongButWellIntendedAutocompleteValueError.md': [
    'autofill-sign-in-form',
  ],
  'genericFormInputWithNoLabelError.md': ['forms'],
  'genericFormLabelForMatchesNonExistingIdError.md': ['forms'],
  'genericFormLabelForNameError.md': ['forms'],
  'LowTextContrast.md': ['color'],
  'mixedContent.md': ['security'],
};

interface SearchResultItem {
  id: string;
  similarity: number;
}

interface SearchModule {
  searchUseCases: (
    query: string,
    limit?: number,
    minSimilarity?: number,
    embedder?: unknown,
  ) => Promise<SearchResultItem[]>;
}

interface MappingTables {
  lighthouse: Readonly<Record<string, readonly string[]>>;
  devTools: Readonly<Record<string, readonly string[]>>;
}

interface QueryItem {
  key: string;
  query: string;
}

interface CliOptions {
  mwgDir: string;
  checkOnly: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null;
};

const isStringArray = (value: unknown): value is readonly string[] => {
  if (!Array.isArray(value)) {
    return false;
  }
  for (const entry of value) {
    if (typeof entry !== 'string') {
      return false;
    }
  }
  return true;
};

const isMappingRecord = (
  value: unknown,
): value is Readonly<Record<string, readonly string[]>> => {
  if (!isRecord(value)) {
    return false;
  }
  for (const guides of Object.values(value)) {
    if (!isStringArray(guides)) {
      return false;
    }
  }
  return true;
};

const isSearchModule = (value: unknown): value is SearchModule => {
  return isRecord(value) && typeof value.searchUseCases === 'function';
};

const extractMappingTables = (value: unknown): MappingTables | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const lighthouse = value['LIGHTHOUSE_AUDIT_TO_MWG_GUIDES'];
  const devTools = value['DEVTOOLS_ISSUE_TO_MWG_GUIDES'];
  if (!isMappingRecord(lighthouse) || !isMappingRecord(devTools)) {
    return undefined;
  }
  return {lighthouse, devTools};
};

function parseCliOptions(): CliOptions {
  const args = process.argv.slice(2);
  let explicitMwgDir: string | undefined;
  let checkOnly = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check') {
      checkOnly = true;
    } else if (arg === '--mwg-dir' && args[i + 1]) {
      explicitMwgDir = path.resolve(args[i + 1]);
      i++;
    } else if (arg.startsWith('--mwg-dir=')) {
      explicitMwgDir = path.resolve(arg.slice('--mwg-dir='.length));
    }
  }

  if (explicitMwgDir) {
    return {mwgDir: explicitMwgDir, checkOnly};
  }

  const candidates = [
    path.resolve(ROOT_DIR, '../mwg'),
    path.resolve(ROOT_DIR, '../../../mwg'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return {mwgDir: candidate, checkOnly};
    }
  }
  return {mwgDir: candidates[0], checkOnly};
}

function loadPublishedGuideIds(mwgDir: string): Set<string> {
  const candidates = [
    path.join(
      mwgDir,
      'dist/skills-cli/skills/modern-web-guidance/gen/guides.json',
    ),
    path.join(mwgDir, 'dist/skills-cli/skills/modern-web-guidance/guides.json'),
  ];
  const guidesJsonPath = candidates.find(candidate => fs.existsSync(candidate));
  if (!guidesJsonPath) {
    throw new Error(
      `Published MWG guides.json not found under ${mwgDir} (checked: ${candidates.join(', ')}). Build mwg first or pass --mwg-dir.`,
    );
  }

  const raw: unknown = JSON.parse(fs.readFileSync(guidesJsonPath, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid guides.json at ${guidesJsonPath}: expected array`);
  }

  const publishedIds = new Set<string>();
  for (const item of raw) {
    if (isRecord(item) && typeof item.id === 'string' && item.id.length > 0) {
      publishedIds.add(item.id);
    }
  }
  if (publishedIds.size === 0) {
    throw new Error(`No published guide IDs found in ${guidesJsonPath}`);
  }
  return publishedIds;
}

function loadDevToolsDescriptionFiles(): Set<string> {
  const descriptionsDir = path.join(ROOT_DIR, DEVTOOLS_DESCRIPTIONS_REL_DIR);
  if (!fs.existsSync(descriptionsDir)) {
    throw new Error(
      `DevTools issue descriptions directory not found at ${descriptionsDir}`,
    );
  }
  const files = fs
    .readdirSync(descriptionsDir)
    .filter(file => file.endsWith('.md'));
  return new Set(files);
}

function validateGuideRecord(
  label: string,
  entries: Iterable<[string, readonly string[]]>,
  publishedIds: ReadonlySet<string>,
  errors: string[],
): void {
  for (const [key, guides] of entries) {
    if (guides.length === 0) {
      errors.push(`${label}[${key}] has no guide IDs`);
      continue;
    }
    for (const guideId of guides) {
      if (!publishedIds.has(guideId)) {
        errors.push(
          `${label}[${key}] references unpublished/unknown MWG guide ID "${guideId}"`,
        );
      }
    }
  }
}

function validateDevToolsKeysExist(
  label: string,
  keys: Iterable<string>,
  descriptionFiles: ReadonlySet<string>,
  errors: string[],
): void {
  for (const key of keys) {
    if (!descriptionFiles.has(key)) {
      errors.push(
        `${label} key "${key}" does not exist in ${DEVTOOLS_DESCRIPTIONS_REL_DIR}`,
      );
    }
  }
}

function assertValidOverrides(
  publishedIds: ReadonlySet<string>,
  descriptionFiles: ReadonlySet<string>,
): void {
  const errors: string[] = [];
  validateGuideRecord(
    'LIGHTHOUSE_AUDIT_OVERRIDES',
    Object.entries(LIGHTHOUSE_AUDIT_OVERRIDES),
    publishedIds,
    errors,
  );
  validateGuideRecord(
    'DEVTOOLS_ISSUE_OVERRIDES',
    Object.entries(DEVTOOLS_ISSUE_OVERRIDES),
    publishedIds,
    errors,
  );
  validateDevToolsKeysExist(
    'DEVTOOLS_ISSUE_OVERRIDES',
    Object.keys(DEVTOOLS_ISSUE_OVERRIDES),
    descriptionFiles,
    errors,
  );

  if (errors.length > 0) {
    throw new Error(
      `MWG override validation failed (${errors.length} error(s)):\n- ${errors.join('\n- ')}`,
    );
  }
}

function assertValidMappings(
  lighthouseEntries: Iterable<[string, readonly string[]]>,
  devToolsEntries: Iterable<[string, readonly string[]]>,
  publishedIds: ReadonlySet<string>,
  descriptionFiles: ReadonlySet<string>,
): void {
  const errors: string[] = [];
  const devToolsKeys: string[] = [];
  const devToolsList: Array<[string, readonly string[]]> = [];
  for (const entry of devToolsEntries) {
    devToolsKeys.push(entry[0]);
    devToolsList.push(entry);
  }

  validateGuideRecord(
    'LIGHTHOUSE_AUDIT_TO_MWG_GUIDES',
    lighthouseEntries,
    publishedIds,
    errors,
  );
  validateGuideRecord(
    'DEVTOOLS_ISSUE_TO_MWG_GUIDES',
    devToolsList,
    publishedIds,
    errors,
  );
  validateDevToolsKeysExist(
    'DEVTOOLS_ISSUE_TO_MWG_GUIDES',
    devToolsKeys,
    descriptionFiles,
    errors,
  );

  if (errors.length > 0) {
    throw new Error(
      `MWG mapping validation failed (${errors.length} error(s)):\n- ${errors.join('\n- ')}`,
    );
  }
}

function normalizeQuery(text: string): string {
  const cleaned = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_QUERY_CHARS);
}

function readJsStringExpression(block: string, startIndex: number): string {
  let i = startIndex;
  const pieces: string[] = [];
  while (i < block.length) {
    while (i < block.length && /\s/.test(block[i])) {
      i++;
    }
    const quote = block[i];
    if (quote !== "'" && quote !== '"' && quote !== '`') {
      break;
    }
    i++;
    let str = '';
    while (i < block.length) {
      const ch = block[i];
      if (ch === '\\' && i + 1 < block.length) {
        str += block[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        break;
      }
      str += ch;
      i++;
    }
    pieces.push(str);
    while (i < block.length && /\s/.test(block[i])) {
      i++;
    }
    if (block[i] === '+') {
      i++;
      continue;
    }
    break;
  }
  return pieces.join('');
}

function extractAuditQuery(source: string): string {
  const uiStart = source.indexOf('const UIStrings = {');
  if (uiStart === -1) {
    return '';
  }
  const uiEnd = source.indexOf('};', uiStart);
  const block =
    uiEnd !== -1
      ? source.slice(uiStart, uiEnd)
      : source.slice(uiStart, uiStart + 3000);
  const withoutComments = block
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');

  const parts: string[] = [];
  for (const field of ['title', 'failureTitle', 'description']) {
    const fieldRegex = new RegExp(`\\b${field}\\s*:\\s*`);
    const fieldMatch = fieldRegex.exec(withoutComments);
    if (fieldMatch) {
      const extracted = readJsStringExpression(
        withoutComments,
        fieldMatch.index + fieldMatch[0].length,
      );
      if (extracted) {
        parts.push(extracted);
      }
    }
  }
  return normalizeQuery(parts.join(' '));
}

function collectLighthouseQueryItems(): QueryItem[] {
  const defaultConfigPath = path.join(
    ROOT_DIR,
    'node_modules/lighthouse/core/config/default-config.js',
  );
  const auditsDir = path.join(ROOT_DIR, 'node_modules/lighthouse/core/audits');
  const configSource = fs.readFileSync(defaultConfigPath, 'utf8');
  const auditsStart = configSource.indexOf('audits: [');
  const groupsStart = configSource.indexOf('groups: {', auditsStart);
  const auditsBlock =
    auditsStart !== -1 && groupsStart !== -1
      ? configSource.slice(auditsStart, groupsStart)
      : '';

  const auditPaths: string[] = [];
  const entryRegex = /'([^']+)'/g;
  let match = entryRegex.exec(auditsBlock);
  while (match !== null) {
    auditPaths.push(match[1]);
    match = entryRegex.exec(auditsBlock);
  }

  const items: QueryItem[] = [];
  for (const auditRelPath of auditPaths) {
    if (
      auditRelPath.startsWith('insights/') ||
      auditRelPath.startsWith('metrics/')
    ) {
      continue;
    }
    const auditFilePath = path.join(auditsDir, `${auditRelPath}.js`);
    if (!fs.existsSync(auditFilePath)) {
      continue;
    }
    const auditSource = fs.readFileSync(auditFilePath, 'utf8');
    const idMatch = /\bid:\s*'([^']+)'/.exec(auditSource);
    const id = idMatch ? idMatch[1] : path.basename(auditRelPath);
    if (!id || LIGHTHOUSE_AUDIT_DENYLIST.has(id)) {
      continue;
    }

    const query = extractAuditQuery(auditSource);
    if (query) {
      items.push({key: id, query});
    }
  }
  return items;
}

function collectDevToolsIssueQueryItems(
  descriptionFiles: ReadonlySet<string>,
): QueryItem[] {
  const descriptionsDir = path.join(ROOT_DIR, DEVTOOLS_DESCRIPTIONS_REL_DIR);
  const files = [...descriptionFiles].sort((a, b) => a.localeCompare(b));

  const items: QueryItem[] = [];
  for (const file of files) {
    if (DEVTOOLS_ISSUE_DENYLIST.has(file)) {
      continue;
    }
    const rawMarkdown = fs.readFileSync(
      path.join(descriptionsDir, file),
      'utf8',
    );
    const query = normalizeQuery(rawMarkdown.replace(/^#\s+/gm, ''));
    if (query) {
      items.push({key: file, query});
    }
  }
  return items;
}

async function runSemanticSearch(
  searchMjsPath: string,
  items: readonly QueryItem[],
): Promise<Map<string, string[]>> {
  const searchUrl = pathToFileURL(searchMjsPath).href;
  const importedSearch: unknown = await import(searchUrl);
  if (!isSearchModule(importedSearch)) {
    throw new Error(`Invalid MWG search module at ${searchMjsPath}`);
  }

  const semanticMap = new Map<string, string[]>();
  for (const item of items) {
    const matches = await importedSearch.searchUseCases(
      item.query,
      MAX_GUIDES_PER_ITEM,
      MIN_SIMILARITY,
    );
    const semanticIds: string[] = [];
    for (const match of matches) {
      if (match.similarity >= MIN_SIMILARITY) {
        semanticIds.push(match.id);
      }
    }
    if (semanticIds.length > 0) {
      semanticMap.set(item.key, semanticIds);
    }
  }
  return semanticMap;
}

function mergeGuides(
  overrideIds: readonly string[] | undefined,
  semanticIds: readonly string[],
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  const combined = [...(overrideIds ?? []), ...semanticIds];
  for (const id of combined) {
    if (id && !seen.has(id)) {
      seen.add(id);
      merged.push(id);
      if (merged.length >= MAX_GUIDES_PER_ITEM) {
        break;
      }
    }
  }
  return merged;
}

function buildFinalMappings(
  keys: readonly string[],
  semanticMap: Map<string, string[]>,
  overrides: Readonly<Record<string, readonly string[]>>,
  denylist: ReadonlySet<string>,
): Map<string, string[]> {
  const mappings = new Map<string, string[]>();
  for (const key of keys) {
    if (denylist.has(key)) {
      continue;
    }
    const semanticIds = semanticMap.get(key) ?? [];
    const guides = mergeGuides(overrides[key], semanticIds);
    if (guides.length > 0) {
      mappings.set(key, guides);
    }
  }

  for (const [overrideKey, overrideGuides] of Object.entries(overrides)) {
    if (!mappings.has(overrideKey) && !denylist.has(overrideKey)) {
      mappings.set(overrideKey, mergeGuides(overrideGuides, []));
    }
  }

  return new Map(
    [...mappings.entries()].sort(([keyA], [keyB]) => keyA.localeCompare(keyB)),
  );
}

function formatMappingRecord(mappings: Map<string, string[]>): string {
  const lines: string[] = [];
  for (const [key, guides] of mappings.entries()) {
    const formattedKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)
      ? key
      : `'${key}'`;
    const formattedGuides = guides.map(guide => `'${guide}'`).join(', ');
    lines.push(`  ${formattedKey}: [${formattedGuides}],`);
  }
  return lines.join('\n');
}

function generateMwgMappingSource(
  lighthouseMappings: Map<string, string[]>,
  devToolsIssueMappings: Map<string, string[]>,
): string {
  return `/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// Generated by scripts/update-mwg-mappings.ts. Do not edit manually.

export const LIGHTHOUSE_AUDIT_TO_MWG_GUIDES: Readonly<
  Record<string, readonly string[]>
> = {
${formatMappingRecord(lighthouseMappings)}
};

export const DEVTOOLS_ISSUE_TO_MWG_GUIDES: Readonly<
  Record<string, readonly string[]>
> = {
${formatMappingRecord(devToolsIssueMappings)}
};

export function getMwgGuidesForLighthouseAudit(auditId: string): string[] {
  if (!auditId || !Object.hasOwn(LIGHTHOUSE_AUDIT_TO_MWG_GUIDES, auditId)) {
    return [];
  }
  const guides = LIGHTHOUSE_AUDIT_TO_MWG_GUIDES[auditId];
  return guides ? [...guides] : [];
}

export function getMwgGuidesForDevToolsIssue(
  descriptionFile: string | undefined,
): string[] {
  if (
    !descriptionFile ||
    !Object.hasOwn(DEVTOOLS_ISSUE_TO_MWG_GUIDES, descriptionFile)
  ) {
    return [];
  }
  const guides = DEVTOOLS_ISSUE_TO_MWG_GUIDES[descriptionFile];
  return guides ? [...guides] : [];
}

export function formatMwgRampSection(guideIds: readonly string[]): string {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of guideIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) {
    return '';
  }
  return \`Modern Web Guidance: retrieve \\\`\${uniqueIds.join(',')}\\\` via the modern-web-guidance skill or \\\`npx -y modern-web-guidance@latest retrieve \${uniqueIds.join(',')}\\\`\`;
}
`;
}

async function runCheck(
  outputPath: string,
  publishedIds: ReadonlySet<string>,
  descriptionFiles: ReadonlySet<string>,
): Promise<void> {
  assertValidOverrides(publishedIds, descriptionFiles);
  if (!fs.existsSync(outputPath)) {
    throw new Error(`Committed mapping file not found at ${outputPath}`);
  }
  const mappingUrl = pathToFileURL(outputPath).href;
  const imported: unknown = await import(mappingUrl);
  const tables = extractMappingTables(imported);
  if (!tables) {
    throw new Error(`Invalid MWG mapping module at ${outputPath}`);
  }

  const lighthouseEntries = Object.entries(tables.lighthouse);
  const devToolsEntries = Object.entries(tables.devTools);
  assertValidMappings(
    lighthouseEntries,
    devToolsEntries,
    publishedIds,
    descriptionFiles,
  );

  const uniqueSlugs = new Set<string>();
  for (const [, guides] of [...lighthouseEntries, ...devToolsEntries]) {
    for (const guide of guides) {
      uniqueSlugs.add(guide);
    }
  }
  console.log(
    `OK: validated ${lighthouseEntries.length} Lighthouse audits, ${devToolsEntries.length} DevTools issues, and ${uniqueSlugs.size} unique slugs against ${publishedIds.size} published MWG guides.`,
  );
}

async function main(): Promise<void> {
  const {mwgDir, checkOnly} = parseCliOptions();
  const publishedIds = loadPublishedGuideIds(mwgDir);
  const descriptionFiles = loadDevToolsDescriptionFiles();
  const outputPath = path.join(ROOT_DIR, 'src/utils/mwgMapping.ts');

  if (checkOnly) {
    await runCheck(outputPath, publishedIds, descriptionFiles);
    return;
  }

  assertValidOverrides(publishedIds, descriptionFiles);

  const searchMjsPath = path.join(
    mwgDir,
    'dist/skills-cli/skills/modern-web-guidance/search.mjs',
  );
  if (!fs.existsSync(searchMjsPath)) {
    throw new Error(
      `MWG search module not found at ${searchMjsPath}. Build mwg first or pass --mwg-dir.`,
    );
  }

  const lighthouseItems = collectLighthouseQueryItems();
  const devToolsItems = collectDevToolsIssueQueryItems(descriptionFiles);

  const combinedItems: QueryItem[] = [
    ...lighthouseItems.map(item => ({
      ...item,
      key: `lh:${item.key}`,
    })),
    ...devToolsItems.map(item => ({
      ...item,
      key: `dt:${item.key}`,
    })),
  ];

  const combinedMap = await runSemanticSearch(searchMjsPath, combinedItems);
  const lighthouseSemanticMap = new Map<string, string[]>();
  for (const item of lighthouseItems) {
    const ids = combinedMap.get(`lh:${item.key}`);
    if (ids) {
      lighthouseSemanticMap.set(item.key, ids);
    }
  }
  const devToolsSemanticMap = new Map<string, string[]>();
  for (const item of devToolsItems) {
    const ids = combinedMap.get(`dt:${item.key}`);
    if (ids) {
      devToolsSemanticMap.set(item.key, ids);
    }
  }

  const lighthouseMappings = buildFinalMappings(
    lighthouseItems.map(item => item.key),
    lighthouseSemanticMap,
    LIGHTHOUSE_AUDIT_OVERRIDES,
    LIGHTHOUSE_AUDIT_DENYLIST,
  );
  const devToolsIssueMappings = buildFinalMappings(
    devToolsItems.map(item => item.key),
    devToolsSemanticMap,
    DEVTOOLS_ISSUE_OVERRIDES,
    DEVTOOLS_ISSUE_DENYLIST,
  );

  assertValidMappings(
    lighthouseMappings.entries(),
    devToolsIssueMappings.entries(),
    publishedIds,
    descriptionFiles,
  );

  const source = generateMwgMappingSource(
    lighthouseMappings,
    devToolsIssueMappings,
  );
  fs.writeFileSync(outputPath, source, 'utf8');
  console.log(
    `Wrote ${lighthouseMappings.size} Lighthouse audit mappings and ${devToolsIssueMappings.size} DevTools issue mappings to ${outputPath} (validated against ${publishedIds.size} published MWG guides)`,
  );
}

await main();
