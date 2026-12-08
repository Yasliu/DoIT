import { describe, expect, it } from "vitest";
import { buildAgentSetupCommands } from "./mcpSetup";

describe("mcpSetup", () => {
  it("builds Windows and Linux agent setup commands without env when XDG_CONFIG_HOME is default", () => {
    const cmds = buildAgentSetupCommands({
      server_name: "doit",
      executable_path: "C:\\Users\\Yasin\\AppData\\Local\\DoIT\\doit.exe",
      install_kind: "windows",
      xdg_config_home: null,
      available: true,
      unavailable_reason: null,
    });

    expect(cmds.claudeCode).toBe('claude mcp add --scope user doit -- "C:\\Users\\Yasin\\AppData\\Local\\DoIT\\doit.exe" mcp');
    expect(cmds.codex).toBe('codex mcp add doit -- "C:\\Users\\Yasin\\AppData\\Local\\DoIT\\doit.exe" mcp');
    expect(cmds.antigravity).toBe('agy mcp add doit "C:\\Users\\Yasin\\AppData\\Local\\DoIT\\doit.exe" mcp');

    const parsed = JSON.parse(cmds.cursorJson);
    expect(parsed.mcpServers.doit).toEqual({
      command: "C:\\Users\\Yasin\\AppData\\Local\\DoIT\\doit.exe",
      args: ["mcp"],
    });
    expect(cmds.cursorDeeplink.startsWith("cursor://anysphere.cursor-deeplink/mcp/install?name=doit&config=")).toBe(true);
  });

  it("forwards custom XDG_CONFIG_HOME and supports preview server names", () => {
    const cmds = buildAgentSetupCommands({
      server_name: "doit-preview",
      executable_path: "/tmp/DoIT Preview.AppImage",
      install_kind: "appimage",
      xdg_config_home: "/tmp/custom xdg",
      available: true,
      unavailable_reason: null,
    });

    expect(cmds.claudeCode).toContain('--env "XDG_CONFIG_HOME=/tmp/custom xdg" -- "/tmp/DoIT Preview.AppImage" mcp');
    expect(cmds.codex).toContain('codex mcp add doit-preview --env "XDG_CONFIG_HOME=/tmp/custom xdg" -- "/tmp/DoIT Preview.AppImage" mcp');
    const parsed = JSON.parse(cmds.cursorJson);
    expect(parsed.mcpServers["doit-preview"].env).toEqual({ XDG_CONFIG_HOME: "/tmp/custom xdg" });
  });
});
