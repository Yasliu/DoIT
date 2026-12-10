import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SUPPORTED_PLATFORMS = ["linux", "win32"];

const VALID_BUNDLES = {
  linux: ["deb", "rpm", "appimage"],
  win32: ["nsis", "msi"],
};

const BUNDLE_EXTS = {
  deb: [".deb"],
  rpm: [".rpm"],
  appimage: [".AppImage"],
  nsis: [".exe"],
  msi: [".msi"],
};

const RPM_DISTROS = new Set(["fedora", "rhel", "centos", "rocky", "almalinux", "opensuse", "opensuse-leap", "opensuse-tumbleweed", "suse"]);
const DEB_DISTROS = new Set(["debian", "ubuntu"]);

/** Extracts lowercased distro IDs from `/etc/os-release` (`ID` and `ID_LIKE`). */
export function parseOsRelease(text) {
  const tokens = new Set();
  if (!text) return tokens;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (key !== "ID" && key !== "ID_LIKE") continue;
    const val = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    for (const part of val.split(/\s+/)) {
      if (part) tokens.add(part.toLowerCase());
    }
  }
  return tokens;
}

/** Picks the best default Tauri bundle target(s) for the current OS / Linux distro. */
export function detectDefaultBundles(platform, osReleaseText = "") {
  if (platform === "win32") return ["nsis"];
  if (platform === "linux") {
    const tokens = parseOsRelease(osReleaseText);
    for (const id of tokens) {
      if (DEB_DISTROS.has(id)) return ["deb"];
    }
    for (const id of tokens) {
      if (RPM_DISTROS.has(id)) return ["rpm"];
    }
    return ["appimage"];
  }
  throw new Error(`Unsupported OS "${platform}". DoIT supports local builds on Linux and Windows only.`);
}

/** Parses CLI flags for `scripts/build-app.mjs`. */
export function parseArgs(argv) {
  const options = {
    noBundle: false,
    all: false,
    bundles: null,
    debug: false,
    preview: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--no-bundle" || arg === "--bin") {
      options.noBundle = true;
    } else if (arg === "--all") {
      options.all = true;
    } else if (arg === "--debug") {
      options.debug = true;
    } else if (arg === "--preview") {
      options.preview = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--bundles") {
      const next = argv[++i];
      if (!next || next.startsWith("-")) {
        throw new Error('Missing value after "--bundles" (expected comma-separated list, e.g. deb or nsis,msi).');
      }
      options.bundles = parseBundleList(next);
    } else if (arg.startsWith("--bundles=")) {
      const val = arg.slice("--bundles=".length);
      if (!val) {
        throw new Error('Missing value after "--bundles=" (expected comma-separated list, e.g. deb or nsis,msi).');
      }
      options.bundles = parseBundleList(val);
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help to see supported flags.`);
    }
  }

  return options;
}

function parseBundleList(csv) {
  const seen = new Set();
  const list = [];
  for (const raw of csv.split(",")) {
    const item = raw.trim().toLowerCase();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    list.push(item);
  }
  if (list.length === 0) {
    throw new Error("Bundle list cannot be empty.");
  }
  return list;
}

/** Computes the Tauri CLI arguments, env overrides, and expected outputs for a local build. */
export function buildTauriPlan({ platform, osReleaseText = "", env = {}, options = {} }) {
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    throw new Error(`Unsupported OS "${platform}". DoIT supports local builds on Linux and Windows only.`);
  }

  const valid = VALID_BUNDLES[platform];
  const noBundle = Boolean(options.noBundle);
  const debug = Boolean(options.debug);
  const preview = Boolean(options.preview);
  const profile = debug ? "debug" : "release";

  let bundles = [];
  if (!noBundle) {
    if (options.bundles && options.bundles.length > 0) {
      const bad = options.bundles.filter((b) => !valid.includes(b));
      if (bad.length > 0) {
        throw new Error(
          `Unsupported bundle target(s) "${bad.join(", ")}" for ${platform}. Valid targets: ${valid.join(", ")}.`,
        );
      }
      bundles = [...options.bundles];
    } else if (options.all) {
      bundles = [...valid];
    } else {
      bundles = detectDefaultBundles(platform, osReleaseText);
    }
  }

  const tauriArgs = ["build"];
  if (debug) tauriArgs.push("--debug");
  if (noBundle) {
    tauriArgs.push("--no-bundle");
  } else {
    tauriArgs.push("--bundles", bundles.join(","));
  }

  const extraEnv = {};
  if (preview) {
    tauriArgs.push("--config", "src-tauri/tauri.preview.conf.json");
    extraEnv.DOIT_PREVIEW = "1";
  } else if (!env.TAURI_SIGNING_PRIVATE_KEY) {
    tauriArgs.push("--config", '{"bundle":{"createUpdaterArtifacts":false}}');
  }

  const binBase = preview ? "doit-preview" : "doit";
  const binName = platform === "win32" ? `${binBase}.exe` : binBase;
  const binaryRelativePath = path.posix.join("src-tauri", "target", profile, binName);

  return {
    platform,
    profile,
    bundles,
    noBundle,
    preview,
    tauriArgs,
    extraEnv,
    binaryRelativePath,
  };
}

function readLinuxOsRelease() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function findBundles(repoRoot, plan, startedAt) {
  if (plan.noBundle) return [];
  const found = [];
  const bundleRoot = path.join(repoRoot, "src-tauri", "target", plan.profile, "bundle");
  for (const target of plan.bundles) {
    const dir = path.join(bundleRoot, target);
    if (!fs.existsSync(dir)) continue;
    const exts = BUNDLE_EXTS[target] ?? [];
    const matching = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && exts.some((ext) => ent.name.endsWith(ext)))
      .map((ent) => {
        const full = path.join(dir, ent.name);
        const stat = fs.statSync(full);
        return { target, full, rel: path.relative(repoRoot, full), size: stat.size, mtimeMs: stat.mtimeMs };
      });
    const recent = matching.filter((f) => f.mtimeMs >= startedAt - 2000);
    found.push(...(recent.length > 0 ? recent : matching));
  }
  return found;
}

function printUsage() {
  console.log(`DoIT cross-OS local builder (Linux & Windows)

Usage:
  npm run build:app [-- [options]]
  node scripts/build-app.mjs [options]

Options:
  --no-bundle, --bin     Compile only the DoIT binary without creating an installer
  --all                  Build every installer format supported on the current OS
  --bundles <list>       Comma-separated bundle targets (linux: deb,rpm,appimage | win32: nsis,msi)
  --debug                Build with the Cargo debug profile instead of release
  --preview              Build DoIT Preview (DOIT_PREVIEW=1 + src-tauri/tauri.preview.conf.json)
  --dry-run              Print the planned Tauri command and output path without building
  -h, --help             Show this help message

Examples:
  npm run build:app
  npm run build:app -- --no-bundle
  npm run build:app -- --all
  npm run build:app -- --bundles rpm`);
}

function installHint(item) {
  if (item.target === "deb") return `Install/test with: sudo apt install ./${item.rel}`;
  if (item.target === "rpm") return `Install/test with: sudo dnf install ./${item.rel}`;
  if (item.target === "appimage") return `Run with: chmod +x ${item.rel} && ./${item.rel}`;
  return `Run installer: ${item.rel}`;
}

/** Formats the CLI hint for launching an unbundled binary on the current OS. */
export function formatBinaryRunHint(plan) {
  return plan.platform === "win32"
    ? `Run binary directly: ${plan.binaryRelativePath.replaceAll("/", "\\")}`
    : `Run binary directly: ./${plan.binaryRelativePath}`;
}

/** Matches CLI `argv[1]` against the module URL, folding case on Windows drive letters and paths. */
export function isEntrypointPath(argv1, moduleUrl, platform = process.platform) {
  if (typeof argv1 !== "string" || !argv1) return false;
  const invoked = path.resolve(argv1);
  const selfPath = fileURLToPath(moduleUrl);
  return platform === "win32" ? invoked.toLowerCase() === selfPath.toLowerCase() : invoked === selfPath;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[build:app] ${err.message}`);
    process.exit(1);
  }

  if (options.help) {
    printUsage();
    process.exit(0);
  }

  const platform = process.platform;
  const osReleaseText = platform === "linux" ? readLinuxOsRelease() : "";

  let plan;
  try {
    plan = buildTauriPlan({ platform, osReleaseText, env: process.env, options });
  } catch (err) {
    console.error(`[build:app] ${err.message}`);
    process.exit(1);
  }

  const osLabel = platform === "win32" ? "Windows" : "Linux";
  const targetSummary = plan.noBundle ? "binary only (--no-bundle)" : `bundles: ${plan.bundles.join(", ")}`;
  const modeSummary = plan.preview ? "preview" : "standard";
  console.log(`[build:app] OS=${osLabel} | profile=${plan.profile} | ${targetSummary} | mode=${modeSummary}`);

  if (options.dryRun) {
    console.log(`[build:app] tauri args: ${plan.tauriArgs.join(" ")}`);
    console.log(`[build:app] binary: ${plan.binaryRelativePath}`);
    process.exit(0);
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const require = createRequire(import.meta.url);
  let tauriCli;
  try {
    tauriCli = require.resolve("@tauri-apps/cli/tauri.js");
  } catch {
    console.error("[build:app] @tauri-apps/cli not found. Run `npm install` first.");
    process.exit(1);
  }

  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [tauriCli, ...plan.tauriArgs], {
    cwd: repoRoot,
    env: { ...process.env, ...plan.extraEnv },
    stdio: "inherit",
    shell: false,
  });

  if (res.error) {
    console.error(`[build:app] Failed to launch Tauri CLI: ${res.error.message}`);
    process.exit(1);
  }
  if (typeof res.status === "number" && res.status !== 0) {
    process.exit(res.status);
  }
  if (res.signal) {
    console.error(`[build:app] Build terminated by signal ${res.signal}`);
    process.exit(1);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\n[build:app] Done in ${elapsedSec}s`);

  const binaryFullPath = path.join(repoRoot, plan.binaryRelativePath);
  if (fs.existsSync(binaryFullPath)) {
    const size = formatBytes(fs.statSync(binaryFullPath).size);
    console.log(`  Binary: ${plan.binaryRelativePath} (${size})`);
  }

  const bundles = findBundles(repoRoot, plan, startedAt);
  for (const item of bundles) {
    console.log(`  Bundle (${item.target}): ${item.rel} (${formatBytes(item.size)})`);
  }
  if (bundles.length > 0) {
    console.log(`  ${installHint(bundles[0])}`);
  } else if (fs.existsSync(binaryFullPath)) {
    console.log(`  ${formatBinaryRunHint(plan)}`);
  }
}

const isEntrypoint = isEntrypointPath(process.argv[1], import.meta.url);

if (isEntrypoint) {
  main();
}
