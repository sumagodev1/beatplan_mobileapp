#!/usr/bin/env node
/**
 * Regenerates the API code from the backend contracts (BUILD_GUIDE E.7 / H.1; the backend is the single source):
 *  1. src/core/api/generated.ts   ← beatplan_back/docs/openapi.json (openapi-typescript). The first line records the
 *     sha256 of the spec it was generated from; src/__tests__/contractDrift.test.ts fails when the spec changed and
 *     this was not re-run.
 *  2. src/core/api/authzSeed.generated.ts ← beatplan_back/docs/authz-seed.json (PHASE4_CONTRACT §11): permission
 *     gates (any-of sets), sync push / pull gates, mobile navigation surfaces and items, system role permissions and
 *     the default location-disclosure version. The app (src/core/authz.ts, src/ui/navItems.ts) and the mock server
 *     read ONLY this file — no hand copies, no parsing of backend TypeScript.
 *  4. src/core/api/notificationCatalogue.generated.ts ← beatplan_back/src/notifications/catalogue.ts (PHASE10 §5): key,
 *     event, link and urgency of every catalogue entry (no texts), so the deep-link coverage test checks that every
 *     server link maps to a phone screen. Read with Node's built-in TypeScript type stripping (Node ≥ 22.18; the file
 *     is self-contained data); on an older Node the committed file is kept.
 *  3. src/generated/form-engine/ ← beatplan_back/packages/form-engine (PHASE6_CONTRACT §0): the shared form /
 *     condition engine, copied VERBATIM (src/**) with its conformance fixtures (fixtures/*.json). A manifest
 *     (src/generated/form-engine.manifest.json) records the sha256 of every copied file; the drift test fails when the
 *     backend package changed and this was not re-run. The jest conformance suite runs every fixture.
 * A missing backend checkout is not an error: the committed files are kept.
 * BEATPLAN_BACK_DIR overrides the backend checkout (default ../beatplan_back), e.g. a directory holding docs/ and
 * packages/form-engine extracted from a backend commit (`git show <sha>:docs/openapi.json`). The drift test reads the
 * same variable.
 */
const { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('fs');
const { execSync } = require('child_process');
const { createHash } = require('crypto');
const path = require('path');

const root = path.resolve(__dirname, '..');
const backRoot = process.env.BEATPLAN_BACK_DIR ? path.resolve(process.env.BEATPLAN_BACK_DIR) : path.resolve(root, '../beatplan_back');
const back = path.join(backRoot, 'docs');
const spec = path.join(back, 'openapi.json');
const seed = path.join(back, 'authz-seed.json');
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const enginePkg = path.join(backRoot, 'packages/form-engine');
const engineOut = path.join(root, 'src/generated/form-engine');
const engineManifest = path.join(root, 'src/generated/form-engine.manifest.json');

/** Files of the backend form-engine package the phone vendors: src/** (no tests) + fixtures/*.json, sorted. */
function formEngineFiles(pkg) {
  const out = [];
  const walk = (dir, rel) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(abs).isDirectory()) walk(abs, r);
      else if (/\.(ts|json)$/.test(name) && !/\.(spec|test)\.ts$/.test(name)) out.push(r);
    }
  };
  walk(path.join(pkg, 'src'), '');
  walk(path.join(pkg, 'fixtures'), 'fixtures');
  return out;
}

/** Manifest of the vendored engine: relative path (in src/generated/form-engine) → sha256 of the backend file. */
function formEngineManifest(pkg) {
  const files = formEngineFiles(pkg);
  return Object.fromEntries(files.map((r) => [r, sha256(r.startsWith('fixtures/') ? path.join(pkg, r) : path.join(pkg, 'src', r))]));
}

function vendorFormEngine() {
  if (!existsSync(enginePkg)) {
    console.log(`[gen:api] ${enginePkg} not found — keeping the committed src/generated/form-engine (or the interim engine).`);
    return;
  }
  rmSync(engineOut, { recursive: true, force: true });
  mkdirSync(engineOut, { recursive: true });
  const manifest = formEngineManifest(enginePkg);
  for (const r of Object.keys(manifest)) {
    const from = r.startsWith('fixtures/') ? path.join(enginePkg, r) : path.join(enginePkg, 'src', r);
    const to = path.join(engineOut, r);
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(from, to);
  }
  writeFileSync(engineManifest, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`[gen:api] vendored ${Object.keys(manifest).length} form-engine files into ${path.relative(root, engineOut)}`);
}

/**
 * The part of the platform authorization seed the phone uses. Exported for the drift test, which rebuilds it from the
 * JSON and compares it with the committed file.
 */
function mobileAuthzSeed(json) {
  const isMobile = (surface) => typeof surface === 'string' && surface.startsWith('MOBILE_');
  const gates = json.gates ?? {};
  return {
    version: json.version ?? null,
    gates,
    syncPushGates: json.syncPushGates ?? {},
    syncPullGates: json.syncPullGates ?? {},
    surfaces: (json.surfaces ?? []).filter((s) => isMobile(s.key)),
    navigation: (json.navigation ?? [])
      .filter((n) => isMobile(n.surface))
      // Resolved any-of set: a gated row carries the gate's set (the server sends the same in permissionKeys).
      .map((n) => ({ ...n, permissionKeys: n.gateKey ? [...(gates[n.gateKey] ?? [])] : [...(n.permissionKeys ?? [])] })),
    systemRoles: json.systemRoles ?? [],
    locationDisclosure: json.locationDisclosure ?? { currentVersion: null },
  };
}

function renderAuthzSeed(data, hash) {
  return `// authz-seed-sha256: ${hash}
/**
 * GENERATED by \`npm run gen:api\` (scripts/gen-api.js) from beatplan_back/docs/authz-seed.json — do not edit.
 * Mobile part of the platform authorization seed (PHASE4_CONTRACT §11). src/__tests__/contractDrift.test.ts fails when
 * it differs from the backend JSON.
 */
export const AUTHZ_SEED = ${JSON.stringify(data, null, 2)} as const;
`;
}

const catalogueSrc = path.join(backRoot, 'src/notifications/catalogue.ts');

/** Catalogue part the phone uses: no texts, only what routing needs. Exported for the drift test. */
function mobileCatalogue(entries, routes) {
  return {
    routes: [...routes],
    entries: entries.map((e) => ({ key: e.key, event: e.event, link: e.link ?? null, urgent: !!e.urgent, mandatory: !!e.mandatory })),
  };
}

function renderCatalogue(data, hash) {
  return `// notification-catalogue-sha256: ${hash}
/**
 * GENERATED by \`npm run gen:api\` (scripts/gen-api.js) from beatplan_back/src/notifications/catalogue.ts — do not
 * edit. Every notification event the server sends with its deep link (PHASE10 §5); texts stay on the server.
 */
export const NOTIFICATION_CATALOGUE = ${JSON.stringify(data, null, 2)} as const;
`;
}

function writeCatalogue() {
  if (!existsSync(catalogueSrc)) {
    console.log(`[gen:api] ${catalogueSrc} not found — keeping the committed notificationCatalogue.generated.ts.`);
    return;
  }
  const out = path.join(root, 'src/core/api/notificationCatalogue.generated.ts');
  const script = `import(${JSON.stringify(catalogueSrc)}).then((m) => process.stdout.write(JSON.stringify({ e: m.NOTIFICATION_CATALOGUE, r: m.NOTIFICATION_ROUTES })))`;
  try {
    const raw = JSON.parse(execSync(`node -e ${JSON.stringify(script)}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    writeFileSync(out, renderCatalogue(mobileCatalogue(raw.e, raw.r), sha256(catalogueSrc)));
    console.log(`[gen:api] ${path.relative(root, out)} written (${raw.e.length} events)`);
  } catch {
    console.log('[gen:api] could not read the catalogue (Node without TypeScript type stripping?) — keeping the committed file.');
  }
}

function main() {
  if (existsSync(spec)) {
    const out = path.join(root, 'src/core/api/generated.ts');
    execSync(`npx --yes openapi-typescript "${spec}" -o "${out}"`, { stdio: 'inherit' });
    writeFileSync(out, `// openapi-sha256: ${sha256(spec)}\n${readFileSync(out, 'utf8')}`);
  } else {
    console.log(`[gen:api] ${spec} not found — start/build beatplan_back first. Keeping the committed generated.ts.`);
  }

  if (existsSync(seed)) {
    const json = JSON.parse(readFileSync(seed, 'utf8'));
    const out = path.join(root, 'src/core/api/authzSeed.generated.ts');
    writeFileSync(out, renderAuthzSeed(mobileAuthzSeed(json), sha256(seed)));
    console.log(`[gen:api] ${path.relative(root, out)} written from ${path.relative(root, seed)}`);
  } else {
    console.log(`[gen:api] ${seed} not found — keeping the committed authzSeed.generated.ts.`);
  }

  vendorFormEngine();
  writeCatalogue();
}

module.exports = { mobileAuthzSeed, renderAuthzSeed, formEngineManifest, vendorFormEngine, mobileCatalogue, renderCatalogue };
if (require.main === module) main();
