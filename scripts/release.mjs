#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

// Topological publish order: server first, then atomic DSH plugins, aggregate last.
const RELEASE_PACKAGES = [
  { name: '@weatherping/server', dir: 'packages/server', kind: 'server' },
  { name: '@weatherping/dsh-mcp', dir: 'integrations/dsh/weatherping-mcp', kind: 'plugin' },
  { name: '@weatherping/dsh-notifier', dir: 'integrations/dsh/weatherping-notifier', kind: 'plugin' },
  { name: '@weatherping/dsh-ui', dir: 'integrations/dsh/weatherping-ui', kind: 'plugin' },
  { name: '@weatherping/dsh', dir: 'integrations/dsh/weatherping', kind: 'aggregate' },
];

const args = process.argv.slice(2);
const mode = args[0] ?? '';
const hasFlag = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

function fail(message) {
  console.error(`\n[release] ERROR: ${message}`);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} exited with status ${result.status ?? result.signal}`);
  }
}

function capture(command, commandArgs) {
  return spawnSync(command, commandArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function readPkg(dir) {
  return JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'));
}

function assertVersionsAligned() {
  const versions = new Set(RELEASE_PACKAGES.map(({ dir }) => readPkg(dir).version));
  if (versions.size !== 1) {
    fail(`All 5 release packages must share one version; got: ${[...versions].join(', ')}`);
  }
  return [...versions][0];
}

function assertManifestSafe(manifest, expected, tarballFiles, version) {
  if (manifest.private === true) throw new Error(`${manifest.name}: private:true must not appear in packed manifest`);
  if (manifest.name !== expected.name) throw new Error(`Packed name mismatch: ${manifest.name} !== ${expected.name}`);
  if (manifest.version !== version) throw new Error(`Packed version mismatch for ${manifest.name}: ${manifest.version} !== ${version}`);
  if (manifest.readmeFilename !== 'README.md') {
    throw new Error(`${manifest.name}: readmeFilename must be "README.md" (pnpm publish omits it otherwise, hiding the npm README tab)`);
  }

  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [dep, range] of Object.entries(manifest[key] ?? {})) {
      if (String(range).includes('workspace:')) throw new Error(`${manifest.name}: ${key}.${dep} still uses ${range}`);
      if (['@weatherping/core', '@weatherping/adapters', '@weatherping/app'].includes(dep)) {
        throw new Error(`${manifest.name}: unpublished internal dependency ${dep} leaked into ${key}`);
      }
    }
  }

  const files = new Set(tarballFiles);
  if (expected.kind === 'server') {
    for (const file of ['package/index.js', 'package/index.d.ts', 'package/cli.js', 'package/README.md']) {
      if (!files.has(file)) throw new Error(`Server tarball missing ${file}`);
    }
    if (manifest.bin?.weatherping !== 'cli.js') throw new Error('Server tarball bin.weatherping must point to cli.js');
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (dep.startsWith('@weatherping/')) throw new Error(`Server release must inline workspace packages, found ${dep}`);
    }
  } else {
    if (!manifest.engines?.dsh) throw new Error(`${manifest.name}: missing engines.dsh`);
    if (!manifest.dsh?.bundle?.patch) throw new Error(`${manifest.name}: missing dsh.bundle.patch`);
    for (const file of ['package/cordis.patch.yml', 'package/icon.svg', 'package/locale/en.json', 'package/locale/zh.json']) {
      if (!files.has(file)) throw new Error(`${manifest.name}: tarball missing ${file}`);
    }
    if (typeof manifest.exports?.['./locale/*.json'] !== 'string') {
      throw new Error(`${manifest.name}: package.json must export "./locale/*.json"`);
    }
  }

  if (tarballFiles.some((f) => f.endsWith('.test.js') || f.includes('/test/'))) {
    throw new Error(`${manifest.name}: test files leaked into tarball`);
  }

  if (expected.kind === 'aggregate') {
    for (const dep of ['@weatherping/dsh-mcp', '@weatherping/dsh-notifier', '@weatherping/dsh-ui']) {
      if (manifest.dependencies?.[dep] !== version) {
        throw new Error(`${manifest.name}: expected ${dep}@${version}, got ${manifest.dependencies?.[dep]}`);
      }
    }
  }
  if (expected.name === '@weatherping/dsh-mcp' && manifest.dependencies?.['@weatherping/server'] !== version) {
    throw new Error(`@weatherping/dsh-mcp: expected @weatherping/server@${version}, got ${manifest.dependencies?.['@weatherping/server']}`);
  }
}

function registryVersion(name, version, registry) {
  const viewArgs = ['view', `${name}@${version}`, 'version', '--json', '--fetch-retries=1', '--fetch-timeout=15000'];
  if (registry) viewArgs.push('--registry', registry);
  const result = capture('npm', viewArgs);
  if (result.status === 0) return result.stdout.trim();
  const output = `${result.stderr}\n${result.stdout}`;
  if (output.includes('E404') || output.includes('404')) return null;
  throw new Error(`Cannot verify ${name}@${version} on registry:\n${output.slice(0, 600)}`);
}

function parseSkipSet(raw) {
  const set = new Set();
  if (!raw) return set;
  for (const token of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const name = token.startsWith('@weatherping/') ? token : `@weatherping/${token}`;
    if (!RELEASE_PACKAGES.some((p) => p.name === name)) fail(`Unknown package in --skip: ${token}`);
    set.add(name);
  }
  return set;
}

function preflightRegistry(version, registry, items) {
  console.log(`[release] Checking npm registry (${registry || 'npm config default'}) for public version conflicts...`);
  console.log('[release] Note: versions held in npm Staged Packages are not publicly visible; use --skip for already-staged packages.');
  for (const { name } of items) {
    const existing = registryVersion(name, version, registry);
    if (existing !== null) {
      fail(`${name}@${version} is already public on the registry (${existing}). Bump all 5 versions (or use --skip if intentionally keeping it).`);
    }
    console.log(`  available: ${name}@${version}`);
  }
}

function packAll(outDir) {
  const version = assertVersionsAligned();
  const absOut = resolve(ROOT, outDir ?? '.tmp/release-packages');
  mkdirSync(absOut, { recursive: true });
  console.log(`[release] Packing 5 packages (v${version}) into ${absOut}`);
  const tarballs = [];

  for (const item of RELEASE_PACKAGES) {
    const result = capture('pnpm', ['--filter', item.name, 'pack', '--pack-destination', absOut, '--json']);
    if (result.status !== 0) {
      console.error(result.stderr);
      fail(`pnpm pack failed for ${item.name}`);
    }
    // Lifecycle logs may precede JSON; find the JSON array/object in stdout.
    const start = Math.min(...['[', '{'].map((ch) => { const i = result.stdout.indexOf(ch); return i < 0 ? Infinity : i; }));
    const parsed = JSON.parse(result.stdout.slice(start));
    const entry = Array.isArray(parsed) ? parsed[0] : parsed;
    const tgz = entry.filename && existsSync(entry.filename)
      ? entry.filename
      : join(absOut, `${item.name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`);
    if (!existsSync(tgz)) fail(`Tarball not found after packing ${item.name}: ${tgz}`);

    const files = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', tgz, 'package/package.json'], { encoding: 'utf8' }));
    assertManifestSafe(manifest, item, files, version);
    tarballs.push(tgz);
    console.log(`  ok ${manifest.name}@${manifest.version} (${files.length} files, deps: ${Object.keys(manifest.dependencies ?? {}).join(', ') || 'none'})`);
  }
  console.log(`[release] All ${tarballs.length} tarballs passed manifest and file checks.`);
  return tarballs;
}

function dryRun(noGitChecks, skipSet) {
  assertVersionsAligned();
  const targets = RELEASE_PACKAGES.filter((item) => !skipSet.has(item.name));
  for (const item of targets) {
    const publishArgs = ['--filter', item.name, 'publish', '--dry-run', '--access', 'public', '--embed-readme'];
    if (noGitChecks) publishArgs.push('--no-git-checks');
    console.log(`\n[release] Dry run: ${item.name}`);
    run('pnpm', publishArgs);
  }
  console.log('\n[release] Dry run finished; nothing was uploaded.');
}

function realPublish({ skipCheck, noGitChecks, registry, skipSet }) {
  const version = assertVersionsAligned();
  const targets = RELEASE_PACKAGES.filter((item) => !skipSet.has(item.name));
  const skipped = RELEASE_PACKAGES.filter((item) => skipSet.has(item.name));
  if (targets.length === 0) {
    console.log('[release] All 5 packages were skipped via --skip; nothing to do.');
    return;
  }
  console.log(`[release] Publishing ${targets.length} package(s) at v${version}: ${targets.map((t) => t.name).join(', ')}`);
  if (skipped.length) console.log(`[release] Skipping: ${skipped.map((s) => s.name).join(', ')}`);

  if (!noGitChecks) {
    const dirty = capture('git', ['status', '--porcelain']).stdout.trim();
    if (dirty) fail('Working tree is not clean. Commit or stash changes first (or pass --no-git-checks explicitly).');
  }

  const whoami = capture('npm', ['whoami', ...(registry ? ['--registry', registry] : [])]);
  if (whoami.status !== 0) fail('Not logged in to npm. Run `npm login` with an account that can publish to @weatherping first.');
  console.log(`[release] npm user: ${whoami.stdout.trim()}`);

  preflightRegistry(version, registry, targets);

  if (!skipCheck) {
    console.log('\n[release] Running full gate: pnpm check');
    run('pnpm', ['check']);
  }

  // pnpm defaults publish-wait-timeout to 0 (no availability wait). Do not enable it by default:
  // staged packages and CDN propagation are not immediately visible on registry.npmjs.org.
  for (const item of targets) {
    const publishArgs = ['--filter', item.name, 'publish', '--access', 'public', '--embed-readme'];
    if (noGitChecks) publishArgs.push('--no-git-checks');
    if (registry) publishArgs.push('--registry', registry);
    console.log(`\n[release] Publishing ${item.name}@${version}`);
    try {
      run('pnpm', publishArgs);
    } catch (error) {
      console.error(`\n[release] ${item.name} failed or was not confirmed by pnpm.`);
      console.error('[release] Before retrying, check BOTH:');
      console.error(`  1. Public registry: npm view ${item.name}@${version} version`);
      console.error(`  2. Staged queue: https://www.npmjs.com/settings/${whoami.stdout.trim()}/staged-packages`);
      console.error('[release] If it is already staged/published, re-running will fail with 409 — pass --skip <name> to upload only the remaining packages.');
      throw error;
    }
  }

  console.log(`\n[release] pnpm publish finished for ${targets.length} package(s) at v${version}.`);
  console.log(`[release] If npm held any uploads in Staged Packages (common with 2FA accounts), approve them here with 2FA:`);
  console.log(`  https://www.npmjs.com/settings/${whoami.stdout.trim()}/staged-packages`);
  console.log('[release] Verify public availability after approval:');
  for (const { name } of targets) console.log(`  npm view ${name}@${version} version`);
}

try {
  if (mode === 'pack') {
    packAll(valueOf('--out'));
  } else if (mode === 'dry-run') {
    dryRun(hasFlag('--no-git-checks'), parseSkipSet(valueOf('--skip')));
  } else if (mode === 'publish') {
    realPublish({
      skipCheck: hasFlag('--skip-check'),
      noGitChecks: hasFlag('--no-git-checks'),
      registry: valueOf('--registry'),
      skipSet: parseSkipSet(valueOf('--skip')),
    });
  } else {
    console.log(`Usage:
  node scripts/release.mjs pack [--out <dir>]
  node scripts/release.mjs dry-run [--no-git-checks] [--skip <pkg1,pkg2>]
  node scripts/release.mjs publish [--skip-check] [--no-git-checks] [--skip <pkg1,pkg2>] [--registry <url>]`);
    process.exitCode = mode ? 1 : 0;
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
