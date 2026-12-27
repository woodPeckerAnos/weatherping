import { chmodSync, copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsdown';

const serverDir = fileURLToPath(new URL('../', import.meta.url));
const releaseDir = join(serverDir, 'release-dist');
const tsconfig = join(serverDir, 'tsconfig.json');
const EXTERNAL_DEPS = ['@modelcontextprotocol/sdk', 'yaml', 'zod'];

await build({
  cwd: serverDir,
  tsconfig,
  entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
  outDir: releaseDir,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  fixedExtension: false,
  clean: true,
  hash: true,
  sourcemap: true,
  deps: {
    // Inline workspace packages (core / adapters / app); keep npm dependencies external.
    alwaysBundle: [/^@weatherping\//],
    // onlyImport below is the authoritative gate on what the emitted JS may import.
    onlyBundle: false,
    onlyImport: EXTERNAL_DEPS,
    dts: {
      alwaysBundle: [/^@weatherping\//],
    },
  },
  dts: {
    generator: 'tsc',
    resolver: 'tsc',
    sourcemap: false,
  },
});

const cliPath = join(releaseDir, 'cli.js');
const indexPath = join(releaseDir, 'index.js');
for (const file of [indexPath, cliPath, join(releaseDir, 'index.d.ts')]) {
  if (!existsSync(file)) throw new Error(`Release build missing expected file: ${file}`);
}

const cliSource = readFileSync(cliPath, 'utf8');
if (!cliSource.startsWith('#!')) {
  writeFileSync(cliPath, `#!/usr/bin/env node\n${cliSource}`, 'utf8');
}
chmodSync(cliPath, 0o755);

const sourceManifest = JSON.parse(readFileSync(join(serverDir, 'package.json'), 'utf8'));
const externalDependencies = {};
for (const [name, range] of Object.entries(sourceManifest.dependencies ?? {})) {
  if (!name.startsWith('@weatherping/')) externalDependencies[name] = range;
}

const releaseManifest = {
  name: sourceManifest.name,
  version: sourceManifest.version,
  description: sourceManifest.description,
  type: 'module',
  readmeFilename: 'README.md',
  bin: { weatherping: 'cli.js' },
  exports: {
    '.': { types: './index.d.ts', default: './index.js' },
  },
  engines: { node: '>=22' },
  dependencies: externalDependencies,
};
for (const key of ['keywords', 'repository', 'homepage', 'bugs', 'license']) {
  if (sourceManifest[key] !== undefined) releaseManifest[key] = sourceManifest[key];
}

writeFileSync(join(releaseDir, 'package.json'), `${JSON.stringify(releaseManifest, null, 2)}\n`, 'utf8');
copyFileSync(join(serverDir, 'README.md'), join(releaseDir, 'README.md'));

// Guardrails: the published tarball must not require unpublished workspace packages.
const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']@weatherping\/(?:core|adapters|app)(?:\/[^"']*)?["']/g;
for (const entry of readdirSync(releaseDir, { withFileTypes: true })) {
  if (!entry.isFile() || (!entry.name.endsWith('.js') && !entry.name.endsWith('.d.ts'))) continue;
  const filePath = join(releaseDir, entry.name);
  const matches = readFileSync(filePath, 'utf8').match(importPattern);
  if (matches) {
    throw new Error(`Unbundled workspace imports found in ${relative(serverDir, filePath)}: ${matches.join(', ')}`);
  }
}

console.log(`Built self-contained release package at ${relative(process.cwd(), releaseDir) || releaseDir}`);
