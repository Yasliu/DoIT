import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildTauriPlan,
  detectDefaultBundles,
  formatBinaryRunHint,
  isEntrypointPath,
  parseArgs,
  parseOsRelease,
} from "./build-app.mjs";

describe("scripts/build-app", () => {
  it("detects default Linux bundle targets from os-release and defaults Windows to nsis", () => {
    expect(detectDefaultBundles("linux", 'ID=zorin\nID_LIKE="ubuntu debian"\n')).toEqual(["deb"]);
    expect(detectDefaultBundles("linux", "ID=ubuntu\n")).toEqual(["deb"]);
    expect(detectDefaultBundles("linux", "ID=fedora\n")).toEqual(["rpm"]);
    expect(detectDefaultBundles("linux", "ID=rocky\nID_LIKE=\"rhel centos fedora\"\n")).toEqual(["rpm"]);
    expect(detectDefaultBundles("linux", "ID=arch\n")).toEqual(["appimage"]);
    expect(detectDefaultBundles("linux", "")).toEqual(["appimage"]);
    expect(detectDefaultBundles("win32", "")).toEqual(["nsis"]);

    const tokens = parseOsRelease('ID="ubuntu"\nID_LIKE=debian\n');
    expect(tokens.has("ubuntu")).toBe(true);
    expect(tokens.has("debian")).toBe(true);
  });

  it("selects all platform targets with --all and rejects unsupported OSes", () => {
    const winAll = buildTauriPlan({
      platform: "win32",
      env: {},
      options: parseArgs(["--all"]),
    });
    expect(winAll.bundles).toEqual(["nsis", "msi"]);
    expect(winAll.tauriArgs).toContain("nsis,msi");
    expect(winAll.binaryRelativePath).toBe("src-tauri/target/release/doit.exe");

    const linuxAll = buildTauriPlan({
      platform: "linux",
      osReleaseText: "ID=ubuntu\n",
      env: {},
      options: parseArgs(["--all"]),
    });
    expect(linuxAll.bundles).toEqual(["deb", "rpm", "appimage"]);
    expect(linuxAll.binaryRelativePath).toBe("src-tauri/target/release/doit");

    expect(() => buildTauriPlan({ platform: "darwin", env: {}, options: {} })).toThrow(/Unsupported OS "darwin"/);
    expect(() => buildTauriPlan({ platform: "freebsd", env: {}, options: {} })).toThrow(/Unsupported OS "freebsd"/);
  });

  it("rejects mismatched bundle flags across platforms and unknown CLI options", () => {
    expect(() =>
      buildTauriPlan({
        platform: "linux",
        env: {},
        options: parseArgs(["--bundles", "nsis"]),
      }),
    ).toThrow(/Unsupported bundle target\(s\) "nsis" for linux/);

    expect(() =>
      buildTauriPlan({
        platform: "win32",
        env: {},
        options: parseArgs(["--bundles=deb"]),
      }),
    ).toThrow(/Unsupported bundle target\(s\) "deb" for win32/);

    expect(() => parseArgs(["--wat"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["--bundles"])).toThrow(/Missing value/);
  });

  it("disables updater artifacts without signing key and configures --no-bundle, --debug, and --preview", () => {
    const unsigned = buildTauriPlan({
      platform: "linux",
      osReleaseText: "ID=ubuntu\n",
      env: {},
      options: parseArgs([]),
    });
    expect(unsigned.tauriArgs).toEqual([
      "build",
      "--bundles",
      "deb",
      "--config",
      '{"bundle":{"createUpdaterArtifacts":false}}',
    ]);
    expect(unsigned.extraEnv).toEqual({});

    const signed = buildTauriPlan({
      platform: "win32",
      env: { TAURI_SIGNING_PRIVATE_KEY: "dummy-key" },
      options: parseArgs(["--debug", "--no-bundle"]),
    });
    expect(signed.profile).toBe("debug");
    expect(signed.tauriArgs).toEqual(["build", "--debug", "--no-bundle"]);
    expect(signed.binaryRelativePath).toBe("src-tauri/target/debug/doit.exe");

    const preview = buildTauriPlan({
      platform: "win32",
      env: {},
      options: parseArgs(["--preview"]),
    });
    expect(preview.tauriArgs).toEqual([
      "build",
      "--bundles",
      "nsis",
      "--config",
      "src-tauri/tauri.preview.conf.json",
    ]);
    expect(preview.extraEnv).toEqual({ DOIT_PREVIEW: "1" });
    expect(preview.binaryRelativePath).toBe("src-tauri/target/release/doit-preview.exe");
  });

  it("handles Windows case-insensitive entrypoint paths and binary run hints", () => {
    const resolved = path.resolve("scripts/build-app.mjs");
    const url = pathToFileURL(resolved).href;

    expect(isEntrypointPath(resolved, url, "linux")).toBe(true);
    expect(isEntrypointPath(resolved.toUpperCase(), url, "linux")).toBe(false);
    expect(isEntrypointPath(resolved.toUpperCase(), url, "win32")).toBe(true);
    expect(isEntrypointPath(undefined, url, "win32")).toBe(false);

    expect(formatBinaryRunHint({ platform: "win32", binaryRelativePath: "src-tauri/target/release/doit.exe" })).toBe(
      "Run binary directly: src-tauri\\target\\release\\doit.exe",
    );
    expect(formatBinaryRunHint({ platform: "linux", binaryRelativePath: "src-tauri/target/release/doit" })).toBe(
      "Run binary directly: ./src-tauri/target/release/doit",
    );
  });
});
