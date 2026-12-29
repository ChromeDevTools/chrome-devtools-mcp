// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

/**
 * @file Writes THIRD_PARTY_NOTICES, per-bundle notice files, and
 * bundled-packages.json for the bundles in src/third_party. The esbuild
 * metafiles list the files included in each bundle. Based on
 * `generateThirdPartyNotices` in Lighthouse's build/build-bundle-mcp.js.
 */

import {execSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';

const ALLOWED_LICENSES = [
  'MIT',
  'Apache 2.0',
  'Apache-2.0',
  'BSD-3-Clause',
  'BSD-2-Clause',
  'ISC',
  '0BSD',
];

const DIVIDER =
  '\n\n-------------------- DEPENDENCY DIVIDER --------------------\n\n';

const DEVTOOLS_URL = 'https://github.com/ChromeDevTools/devtools-frontend';
const MCP_URL = 'https://github.com/ChromeDevTools/chrome-devtools-mcp';
const FRONT_END_SEGMENT = '/front_end/';
const FRONT_END_THIRD_PARTY_SEGMENT = '/front_end/third_party/';

interface SupplementalPackageEntry {
  verifiedVersion: string;
  notices: readonly Notice[];
}

// TODO(b/599447259): Remove once @modelcontextprotocol/server emits
// third-party notices for its pre-bundled dependencies. Per
// opensource-licensing@ guidance, re-verify the bundled dependency list and
// notices whenever @modelcontextprotocol/* is upgraded.
const SUPPLEMENTAL_PACKAGE_NOTICES: Readonly<
  Record<string, SupplementalPackageEntry>
> = {
  '@modelcontextprotocol/server': {
    verifiedVersion: '2.4.0',
    notices: [
      {
        name: 'ajv',
        url: 'https://ajv.js.org/',
        version: '8.18.0',
        license: 'MIT',
        licenseText: `The MIT License (MIT)

Copyright (c) 2015-2021 Evgeny Poberezkin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
      },
      {
        name: 'ajv-formats',
        url: 'https://github.com/ajv-validator/ajv-formats',
        version: '3.0.1',
        license: 'MIT',
        licenseText: `MIT License

Copyright (c) 2020 Evgeny Poberezkin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
      },
      {
        name: 'content-type',
        url: 'https://github.com/jshttp/content-type',
        version: '1.0.5',
        license: 'MIT',
        licenseText: `(The MIT License)

Copyright (c) 2015 Douglas Christopher Wilson

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
      },
      {
        name: 'fast-deep-equal',
        url: 'https://github.com/epoberezkin/fast-deep-equal',
        version: '3.1.3',
        license: 'MIT',
        licenseText: `MIT License

Copyright (c) 2017 Evgeny Poberezkin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
      },
      {
        name: 'json-schema-traverse',
        url: 'https://github.com/epoberezkin/json-schema-traverse',
        version: '1.0.0',
        license: 'MIT',
        licenseText: `MIT License

Copyright (c) 2017 Evgeny Poberezkin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
      },
      {
        name: 'fast-uri',
        url: 'https://github.com/fastify/fast-uri',
        version: '3.1.8',
        license: 'BSD-3-Clause',
        licenseText: `Copyright (c) 2011-2021, Gary Court until https://github.com/garycourt/uri-js/commit/a1acf730b4bba3f1097c9f52e7d9d3aba8cdcaae
Copyright (c) 2021-present The Fastify team <https://github.com/fastify/fastify#team>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * The names of any contributors may not be used to endorse or promote
      products derived from this software without specific prior written
      permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDERS AND CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

                                  *   *   *

The complete list of contributors can be found at:
- https://github.com/garycourt/uri-js/graphs/contributors`,
      },
    ],
  },
};

const projectRoot = path.join(import.meta.dirname, '..');
const standaloneDevToolsRoot = path.join(
  projectRoot,
  'third_party',
  'devtools-frontend',
);
const devtoolsRoot = fs.existsSync(
  path.join(standaloneDevToolsRoot, 'front_end'),
)
  ? standaloneDevToolsRoot
  : path.join(projectRoot, '..');

interface Notice {
  name: string;
  url?: string;
  version?: string;
  license: string;
  // Some packages (for example puppeteer-core) ship no license file.
  licenseText?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const property = value[key];
  return typeof property === 'string' ? property : undefined;
}

function getNumber(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const property = value[key];
  return typeof property === 'number' ? property : undefined;
}

function getRecord(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value)) {
    return {};
  }
  const property = value[key];
  return isRecord(property) ? property : {};
}

const readFiles = new Set<string>();

function readUtf8(filePath: string): string {
  readFiles.add(path.resolve(filePath));
  return fs.readFileSync(filePath, 'utf-8');
}

function readJson(filePath: string): unknown {
  return JSON.parse(readUtf8(filePath));
}

function readText(filePath: string): string {
  return readUtf8(filePath).replaceAll('\r', '');
}

function escapeDepfilePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replaceAll(' ', '\\ ');
}

function writeDepfile(
  depfilePath: string,
  outputPath: string,
  inputs: Iterable<string>,
): void {
  const cwd = process.cwd();
  const relativeInputs = Array.from(inputs, inputPath =>
    escapeDepfilePath(path.relative(cwd, inputPath)),
  ).sort();
  const content = `${escapeDepfilePath(outputPath)}: ${relativeInputs.join(' ')}\n`;
  fs.mkdirSync(path.dirname(depfilePath), {recursive: true});
  fs.writeFileSync(depfilePath, content, 'utf-8');
}

function writeIfChanged(filePath: string, content: string): void {
  try {
    if (fs.readFileSync(filePath, 'utf-8') === content) {
      return;
    }
  } catch {
    // File does not exist yet.
  }
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  fs.writeFileSync(filePath, content);
}

function formatNotice(notice: Notice): string {
  const lines = [
    `Name: ${notice.name}`,
    `URL: ${notice.url ?? 'N/A'}`,
    `Version: ${notice.version ?? 'N/A'}`,
    `License: ${notice.license}`,
  ];
  if (notice.licenseText !== undefined) {
    lines.push('', notice.licenseText);
  }
  return lines.join('\n');
}

function assertAllowedLicense(license: string, source: string): void {
  const licenses = license.split(',').map(name => name.trim());
  if (!licenses.every(name => ALLOWED_LICENSES.includes(name))) {
    throw new Error(
      `License violation in ${source}: "${license}" is not in ALLOWED_LICENSES`,
    );
  }
}

function isVirtualModule(modulePath: string): boolean {
  return (
    /^(?:[a-z][a-z0-9+.-]+|\([^)]+\)):/i.test(modulePath) ||
    modulePath.startsWith('<')
  );
}

interface BundleMetafile {
  outputName: string;
  files: Set<string>;
}

/**
 * Returns the output JS filename and non-tree-shaken input files of one bundle
 * as absolute forward-slash normalized paths.
 */
function readBundleMetafile(metafilePath: string): BundleMetafile {
  const metafile = readJson(metafilePath);
  const outputs = getRecord(metafile, 'outputs');
  const jsOutputs = Object.entries(outputs).filter(([outputPath]) =>
    outputPath.endsWith('.js'),
  );
  if (jsOutputs.length !== 1) {
    throw new Error(
      `Expected exactly one .js output in metafile ${metafilePath}, found ${jsOutputs.length}`,
    );
  }
  const [outputPath, output] = jsOutputs[0];
  const files = new Set<string>();
  const inputs = getRecord(output, 'inputs');
  for (const [inputPath, info] of Object.entries(inputs)) {
    if (isVirtualModule(inputPath)) {
      continue;
    }
    const bytesInOutput = getNumber(info, 'bytesInOutput');
    if (bytesInOutput === undefined || bytesInOutput <= 0) {
      continue;
    }
    files.add(path.resolve(inputPath).replaceAll('\\', '/'));
  }
  return {
    outputName: path.basename(outputPath),
    files,
  };
}

interface BundleInputs {
  packageDirs: Set<string>;
  devToolsThirdPartyDirs: Set<string>;
  hasDevToolsFiles: boolean;
}

function collectBundleInputs(files: Set<string>): BundleInputs {
  const packageDirs = new Set<string>();
  const devToolsThirdPartyDirs = new Set<string>();
  let hasDevToolsFiles = false;
  for (const file of files) {
    const packageDir = getPackageDir(file);
    if (packageDir) {
      packageDirs.add(packageDir);
      continue;
    }
    // Generated files are in the build directory, under the same path.
    const index = file.lastIndexOf(FRONT_END_THIRD_PARTY_SEGMENT);
    if (index >= 0) {
      const name = file
        .slice(index + FRONT_END_THIRD_PARTY_SEGMENT.length)
        .split('/')[0];
      devToolsThirdPartyDirs.add(`front_end/third_party/${name}`);
      hasDevToolsFiles = true;
      continue;
    }
    if (file.includes(FRONT_END_SEGMENT)) {
      hasDevToolsFiles = true;
    }
  }
  return {packageDirs, devToolsThirdPartyDirs, hasDevToolsFiles};
}

const EMBEDDED_REGION_RE =
  /^\/\/#region\s+(?:.*node_modules\/\.pnpm\/([^/]+)\/node_modules\/|.*node_modules\/)((?:@[^/]+\/)?[^/\s]+)/gm;

function parsePnpmVersion(pnpmSegment: string): string | undefined {
  const afterScope = pnpmSegment.startsWith('@')
    ? pnpmSegment.slice(1)
    : pnpmSegment;
  const atIndex = afterScope.indexOf('@');
  if (atIndex < 0) {
    return undefined;
  }
  const versionAndPeers = afterScope.slice(atIndex + 1);
  const underscoreIndex = versionAndPeers.indexOf('_');
  return underscoreIndex >= 0
    ? versionAndPeers.slice(0, underscoreIndex)
    : versionAndPeers;
}

/**
 * Scans bundled npm files for rolldown/tsdown `//#region ...node_modules/...`
 * markers that reveal pre-bundled third-party packages inside upstream dist
 * chunks.
 */
function collectEmbeddedDependencies(
  files: Set<string>,
): Map<string, Map<string, string | undefined>> {
  const embeddedByPackageDir = new Map<
    string,
    Map<string, string | undefined>
  >();
  for (const file of files) {
    const packageDir = getPackageDir(file);
    if (!packageDir || !fs.existsSync(file)) {
      continue;
    }
    const content = readUtf8(file);
    for (const match of content.matchAll(EMBEDDED_REGION_RE)) {
      const pnpmSegment = match[1];
      const embeddedName = match[2];
      const embeddedVersion = pnpmSegment
        ? parsePnpmVersion(pnpmSegment)
        : undefined;
      let deps = embeddedByPackageDir.get(packageDir);
      if (!deps) {
        deps = new Map<string, string | undefined>();
        embeddedByPackageDir.set(packageDir, deps);
      }
      deps.set(embeddedName, embeddedVersion);
    }
  }
  return embeddedByPackageDir;
}

function collectPackageNotices(
  packageDirs: Set<string>,
  embeddedByPackageDir: Map<string, Map<string, string | undefined>>,
): Map<string, Notice> {
  // Two installed versions of one package get one notice each.
  const packageNotices = new Map<string, Notice>();
  for (const packageDir of packageDirs) {
    const notice = readPackageNotice(packageDir);
    packageNotices.set(`${notice.name}:${notice.version}`, notice);
    const supplemental = SUPPLEMENTAL_PACKAGE_NOTICES[notice.name];
    const embeddedDeps = embeddedByPackageDir.get(packageDir);
    if (supplemental) {
      if (notice.version !== supplemental.verifiedVersion) {
        throw new Error(
          `Supplemental notices for ${notice.name} were verified for version ` +
            `${supplemental.verifiedVersion}, but found version ` +
            `${notice.version ?? 'unknown'}. Re-verify pre-bundled ` +
            `dependencies and update SUPPLEMENTAL_PACKAGE_NOTICES.`,
        );
      }
      const supplementalByName = new Map<string, Notice>();
      for (const extra of supplemental.notices) {
        assertAllowedLicense(extra.license, `${notice.name} (${extra.name})`);
        supplementalByName.set(extra.name, extra);
        packageNotices.set(`${extra.name}:${extra.version ?? ''}`, extra);
      }
      if (embeddedDeps) {
        for (const [embeddedName, embeddedVersion] of embeddedDeps) {
          if (embeddedName === notice.name) {
            continue;
          }
          const extra = supplementalByName.get(embeddedName);
          if (!extra) {
            throw new Error(
              `${notice.name}@${notice.version ?? 'unknown'} pre-bundles ` +
                `${embeddedName}@${embeddedVersion ?? 'unknown'}, which is ` +
                `missing from SUPPLEMENTAL_PACKAGE_NOTICES.`,
            );
          }
          if (embeddedVersion && extra.version !== embeddedVersion) {
            throw new Error(
              `${notice.name}@${notice.version ?? 'unknown'} pre-bundles ` +
                `${embeddedName}@${embeddedVersion}, but ` +
                `SUPPLEMENTAL_PACKAGE_NOTICES records version ` +
                `${extra.version ?? 'unknown'}. Re-verify its notice.`,
            );
          }
        }
      }
    } else if (embeddedDeps) {
      const unexpected = Array.from(embeddedDeps.keys()).filter(
        name => name !== notice.name,
      );
      if (unexpected.length > 0) {
        throw new Error(
          `${notice.name}@${notice.version ?? 'unknown'} pre-bundles ` +
            `third-party packages (${unexpected.join(', ')}) without ` +
            `SUPPLEMENTAL_PACKAGE_NOTICES entries.`,
        );
      }
    }
  }
  return packageNotices;
}

function sortAndFormatNotices(notices: Iterable<Notice>): string[] {
  return Array.from(notices)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'en') ||
        (a.version ?? '').localeCompare(b.version ?? '', 'en', {numeric: true}),
    )
    .map(formatNotice);
}

/** Returns the absolute directory of the npm package that contains `file`. */
function getPackageDir(file: string): string | undefined {
  const segments = file.split('/');
  const index = segments.lastIndexOf('node_modules');
  if (index < 0) {
    return undefined;
  }
  const length = segments[index + 1]?.startsWith('@') ? 3 : 2;
  if (segments.length <= index + length) {
    return undefined;
  }
  return segments.slice(0, index + length).join('/');
}

function findLicenseFile(directory: string): string | undefined {
  const name = fs
    .readdirSync(directory, {withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .sort()
    .find(candidate => /^licen[sc]e/i.test(candidate));
  return name ? path.join(directory, name) : undefined;
}

function readPackageNotice(packageDir: string): Notice {
  const pkg = readJson(path.join(packageDir, 'package.json'));
  const name = getString(pkg, 'name');
  const license = getString(pkg, 'license');
  if (!name) {
    throw new Error(`Missing package name in ${packageDir}/package.json`);
  }
  if (!license) {
    throw new Error(`Missing license in ${packageDir}/package.json`);
  }
  assertAllowedLicense(license, packageDir);
  const licenseFile = findLicenseFile(packageDir);
  return {
    name,
    url:
      getString(pkg, 'homepage') ??
      getString(pkg, 'repository') ??
      getString(getRecord(pkg, 'repository'), 'url'),
    version: getString(pkg, 'version'),
    license,
    licenseText: licenseFile ? readText(licenseFile) : undefined,
  };
}

function parseReadmeChromium(directory: string): Record<string, string> {
  const readmePath = path.join(devtoolsRoot, directory, 'README.chromium');
  if (!fs.existsSync(readmePath)) {
    throw new Error(`Missing README.chromium in ${directory}`);
  }
  const fields: Record<string, string> = {};
  for (const line of readUtf8(readmePath).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Description:')) {
      break;
    }
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex > 0) {
      const key = trimmed.slice(0, colonIndex).trim();
      fields[key] = trimmed.slice(colonIndex + 1).trim();
    }
  }
  return fields;
}

function readDevToolsThirdPartyNotice(directory: string): Notice {
  const metadata = parseReadmeChromium(directory);
  const license = metadata['License'];
  if (!license) {
    throw new Error(`Missing license in ${directory}/README.chromium`);
  }
  assertAllowedLicense(license, directory);
  const licenseFile = path.join(
    devtoolsRoot,
    directory,
    metadata['License File'] || 'LICENSE',
  );
  if (!fs.existsSync(licenseFile)) {
    throw new Error(`Missing license file ${licenseFile} for ${directory}`);
  }
  return {
    name:
      metadata['Short Name'] || metadata['Name'] || path.basename(directory),
    url: metadata['URL'],
    version: metadata['Version'],
    license,
    licenseText: readText(licenseFile),
  };
}

function getDevToolsCommit(): string | undefined {
  try {
    return execSync('git rev-parse HEAD', {
      cwd: devtoolsRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

function writeBundledPackages(
  outputPath: string,
  bundledNames: Set<string>,
  devToolsCommit: string | undefined,
): void {
  const devDependencies = getRecord(
    readJson(path.join(projectRoot, 'package.json')),
    'devDependencies',
  );
  // Only puppeteer-core is bundled from the puppeteer package.
  devDependencies['puppeteer-core'] ??= devDependencies['puppeteer'];
  const lockedPackages = getRecord(
    readJson(path.join(projectRoot, 'package-lock.json')),
    'packages',
  );

  const bundled: Record<string, unknown> = {};
  for (const [name, versionRange] of Object.entries(devDependencies)) {
    // The Lighthouse bundle is checked in and not built here.
    if (bundledNames.has(name) || name === 'lighthouse') {
      const lockedVersion = getString(
        lockedPackages[`node_modules/${name}`],
        'version',
      );
      bundled[name] = lockedVersion ?? versionRange;
    }
  }
  if (devToolsCommit) {
    bundled[DEVTOOLS_URL] = devToolsCommit;
  }
  writeIfChanged(outputPath, JSON.stringify(bundled, null, 2));
}

function main(): void {
  const {values} = parseArgs({
    options: {
      metafile: {type: 'string', multiple: true, default: []},
      notices: {type: 'string'},
      'bundle-notices-dir': {type: 'string'},
      'bundled-packages': {type: 'string'},
      depfile: {type: 'string'},
    },
    strict: true,
  });
  const noticesPath = values.notices;
  const bundleNoticesDir = values['bundle-notices-dir'];
  const bundledPackagesPath = values['bundled-packages'];
  if (
    !values.metafile.length ||
    !noticesPath ||
    !bundleNoticesDir ||
    !bundledPackagesPath
  ) {
    throw new Error(
      'Usage: generate-third-party-notices.ts --metafile <path>... ' +
        '--notices <path> --bundle-notices-dir <dir> --bundled-packages <path>',
    );
  }

  const devToolsCommit = getDevToolsCommit();
  const devToolsNotice = formatNotice({
    name: 'devtools-frontend',
    url: DEVTOOLS_URL,
    version: devToolsCommit,
    license: 'BSD-3-Clause',
    licenseText: readText(path.join(devtoolsRoot, 'LICENSE')),
  });
  const mcpVersion = getString(
    readJson(path.join(projectRoot, 'package.json')),
    'version',
  );
  const mcpNotice = formatNotice({
    name: 'chrome-devtools-mcp',
    url: MCP_URL,
    version: mcpVersion,
    license: 'BSD-3-Clause',
    licenseText: readText(path.join(projectRoot, 'LICENSE')),
  });
  const lighthouseNotice = [
    'Name: lighthouse',
    'License: Apache-2.0',
    '',
    readText(
      path.join(devtoolsRoot, 'front_end/third_party/lighthouse/LICENSE'),
    ),
  ].join('\n');
  const lighthouseNotices = readUtf8(
    path.join(
      devtoolsRoot,
      'front_end/third_party/lighthouse/LIGHTHOUSE_MCP_BUNDLE_THIRD_PARTY_NOTICES',
    ),
  );

  const allPackageDirs = new Set<string>();
  const allDevToolsThirdPartyDirs = new Set<string>();
  const allFiles = new Set<string>();

  for (const metafilePath of values.metafile) {
    const bundle = readBundleMetafile(metafilePath);
    for (const file of bundle.files) {
      allFiles.add(file);
    }
    const {packageDirs, devToolsThirdPartyDirs, hasDevToolsFiles} =
      collectBundleInputs(bundle.files);
    for (const dir of packageDirs) {
      allPackageDirs.add(dir);
    }
    for (const dir of devToolsThirdPartyDirs) {
      allDevToolsThirdPartyDirs.add(dir);
    }

    const bundleEmbeddedDeps = collectEmbeddedDependencies(bundle.files);
    const bundlePackageNotices = collectPackageNotices(
      packageDirs,
      bundleEmbeddedDeps,
    );
    const bundleNotices = sortAndFormatNotices(bundlePackageNotices.values());
    if (hasDevToolsFiles) {
      bundleNotices.push(devToolsNotice);
    } else {
      bundleNotices.push(mcpNotice);
    }
    for (const directory of Array.from(devToolsThirdPartyDirs).sort()) {
      bundleNotices.push(formatNotice(readDevToolsThirdPartyNotice(directory)));
    }
    writeIfChanged(
      path.join(bundleNoticesDir, `${bundle.outputName}.THIRD_PARTY_NOTICES`),
      bundleNotices.join(DIVIDER).trim(),
    );
  }

  writeIfChanged(
    path.join(
      bundleNoticesDir,
      'lighthouse-devtools-mcp-bundle.js.THIRD_PARTY_NOTICES',
    ),
    `${lighthouseNotice.trim()}${DIVIDER}${lighthouseNotices}`,
  );

  const allEmbeddedDeps = collectEmbeddedDependencies(allFiles);
  const allPackageNotices = collectPackageNotices(
    allPackageDirs,
    allEmbeddedDeps,
  );
  const combinedNotices = sortAndFormatNotices(allPackageNotices.values());
  combinedNotices.push(devToolsNotice, lighthouseNotice);
  for (const directory of Array.from(allDevToolsThirdPartyDirs).sort()) {
    combinedNotices.push(formatNotice(readDevToolsThirdPartyNotice(directory)));
  }
  writeIfChanged(
    noticesPath,
    `${combinedNotices.join(DIVIDER).trim()}${DIVIDER}${lighthouseNotices}`,
  );

  const bundledNames = new Set(
    Array.from(allPackageNotices.values(), notice => notice.name),
  );
  writeBundledPackages(bundledPackagesPath, bundledNames, devToolsCommit);

  if (values.depfile) {
    writeDepfile(values.depfile, noticesPath, readFiles);
  }
}

main();
