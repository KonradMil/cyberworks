#!/usr/bin/env node
/**
 * app-kit – vendoring of @mikroapps/app-kit into an app repository (no registry, no build step).
 *
 *   node <kit>/bin/app-kit.mjs sync  <app-repo> [--dir vendor/app-kit]   copy the published files + write the vendor manifest
 *   node <app>/vendor/app-kit/bin/app-kit.mjs check [<app-repo>] [--min 0.1.0]
 *                                                                           fail when the vendored copy was edited, is
 *                                                                           incomplete, or older than the required minimum
 *   node <kit>/bin/app-kit.mjs files                                        list what `sync` publishes
 *   node <kit>/bin/app-kit.mjs version
 *
 * Where the copy lives: `--dir`, else `appKit.dir` in the app repo's package.json, else `vendor/app-kit`.
 * The minimum version: `--min`, else `appKit.minVersion` in the app repo's package.json.
 * Plain Node (≥ 22), no dependencies – it runs from the vendored copy in CI and on Railway.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KIT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR_MANIFEST = "app-kit.vendor.json";
const DEFAULT_DIR = "vendor/app-kit";
/** Top-level entries a sync publishes (tests and examples never leave the kit repository). */
const PUBLISHED = ["src", "bin", "docs", "README.md", "CHANGELOG.md", "ADOPTING.md"];
const PACKAGE_FIELDS = ["name", "version", "description", "private", "type", "license", "engines", "sideEffects", "bin", "exports", "peerDependencies", "peerDependenciesMeta"];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const toPosix = (p) => p.split(sep).join("/");

function fail(msg) {
  console.error(`app-kit: ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.includes("=") ? a.slice(2).split(/=(.*)/s) : [a.slice(2), argv[++i]];
      if (v === undefined) fail(`missing value for --${k}`);
      args[k] = v;
    } else args._.push(a);
  }
  return args;
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      out.push(...walk(p));
    } else out.push(p);
  }
  return out;
}

const isPublishedFile = (rel) => !/\.test\.tsx?$/.test(rel) && !rel.endsWith(".DS_Store");

/** The published file set of a kit checkout: path → content (package.json trimmed to what consumers need). */
function publishedFiles(root) {
  const files = new Map();
  for (const entry of PUBLISHED) {
    const p = join(root, entry);
    if (!existsSync(p)) continue;
    for (const f of statSync(p).isDirectory() ? walk(p) : [p]) {
      const rel = toPosix(relative(root, f));
      if (isPublishedFile(rel)) files.set(rel, readFileSync(f));
    }
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const trimmed = Object.fromEntries(PACKAGE_FIELDS.filter((k) => pkg[k] !== undefined).map((k) => [k, pkg[k]]));
  files.set("package.json", Buffer.from(`${JSON.stringify(trimmed, null, 2)}\n`));
  return { files, version: pkg.version, name: pkg.name };
}

function contentHash(hashes) {
  return sha256(
    Object.keys(hashes)
      .sort()
      .map((k) => `${k}\0${hashes[k]}\n`)
      .join(""),
  );
}

function appConfig(appRoot) {
  const p = join(appRoot, "package.json");
  if (!existsSync(p)) return {};
  return JSON.parse(readFileSync(p, "utf8")).appKit ?? {};
}

function gitRevision(root) {
  try {
    const rev = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["-C", root, "status", "--porcelain", "--", ...PUBLISHED, "package.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return dirty ? `${rev}+dirty` : rev;
  } catch {
    return null;
  }
}

function cmpVersion(a, b) {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

function sync(args) {
  const appRoot = resolve(args._[1] ?? fail("usage: app-kit sync <app-repo> [--dir vendor/app-kit]"));
  if (!existsSync(join(appRoot, "package.json"))) fail(`${appRoot} has no package.json`);
  const dir = args.dir ?? appConfig(appRoot).dir ?? DEFAULT_DIR;
  const target = resolve(appRoot, dir);
  if (!target.startsWith(appRoot + sep)) fail(`--dir must be inside the app repository`);
  if (existsSync(target) && readdirSync(target).length > 0 && !existsSync(join(target, VENDOR_MANIFEST))) {
    fail(`${dir} exists and is not a vendored app-kit (no ${VENDOR_MANIFEST}) – refusing to overwrite it`);
  }
  const { files, version, name } = publishedFiles(KIT_ROOT);
  rmSync(target, { recursive: true, force: true });
  const hashes = {};
  for (const [rel, content] of files) {
    const p = join(target, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
    hashes[rel] = sha256(content);
  }
  const manifest = {
    name,
    version,
    contentHash: contentHash(hashes),
    source: { repository: "mikroapps-app-kit", revision: gitRevision(KIT_ROOT) },
    syncedAt: new Date().toISOString(),
    note: "Vendored copy of @mikroapps/app-kit – do not edit. Change the kit and run `app-kit sync`; `app-kit check` fails on local edits.",
    files: hashes,
  };
  writeFileSync(join(target, VENDOR_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`app-kit ${version} synced to ${toPosix(relative(process.cwd(), target)) || "."} (${files.size} files, ${manifest.contentHash.slice(0, 12)})`);
}

function check(args) {
  const appRoot = resolve(args._[1] ?? process.cwd());
  const cfg = appConfig(appRoot);
  const dir = args.dir ?? cfg.dir ?? DEFAULT_DIR;
  const target = resolve(appRoot, dir);
  const problems = [];
  const mPath = join(target, VENDOR_MANIFEST);
  if (!existsSync(mPath)) fail(`no vendored app-kit at ${dir} (missing ${VENDOR_MANIFEST}) – run app-kit sync`);
  const manifest = JSON.parse(readFileSync(mPath, "utf8"));
  const expected = manifest.files ?? {};
  if (contentHash(expected) !== manifest.contentHash) problems.push(`${VENDOR_MANIFEST} was edited (content hash mismatch)`);
  for (const [rel, hash] of Object.entries(expected)) {
    const p = join(target, rel);
    if (!existsSync(p)) problems.push(`missing: ${rel}`);
    else if (sha256(readFileSync(p)) !== hash) problems.push(`edited locally: ${rel}`);
  }
  for (const f of walk(target)) {
    const rel = toPosix(relative(target, f));
    if (rel !== VENDOR_MANIFEST && !(rel in expected)) problems.push(`not part of the kit: ${rel}`);
  }
  const min = args.min ?? cfg.minVersion;
  if (min && cmpVersion(manifest.version, min) < 0) problems.push(`version ${manifest.version} is older than the required minimum ${min}`);
  if (problems.length > 0) {
    console.error(`app-kit check failed for ${dir} (${manifest.name}@${manifest.version}):`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error("Fix: change the kit repository, then `node <kit>/bin/app-kit.mjs sync <app-repo>`; never edit the vendored copy.");
    process.exit(1);
  }
  console.log(`app-kit ${manifest.version} at ${dir}: ok (${Object.keys(expected).length} files, ${manifest.contentHash.slice(0, 12)}${min ? `, ≥ ${min}` : ""})`);
}

const args = parseArgs(process.argv.slice(2));
switch (args._[0]) {
  case "sync":
    sync(args);
    break;
  case "check":
    check(args);
    break;
  case "files":
    for (const rel of publishedFiles(KIT_ROOT).files.keys()) console.log(rel);
    break;
  case "version":
    console.log(JSON.parse(readFileSync(join(KIT_ROOT, "package.json"), "utf8")).version);
    break;
  default:
    fail("usage: app-kit sync <app-repo> [--dir …] | check [<app-repo>] [--dir …] [--min x.y.z] | files | version");
}
