import type { McpSetupInfo } from "../api/tauriBridge";

export interface AgentSetupCommands {
  claudeCode: string;
  codex: string;
  antigravity: string;
  cursorJson: string;
  cursorDeeplink: string;
}

function encodeBase64Utf8(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function quoteIfNeeded(value: string): string {
  return /[^A-Za-z0-9_./:@%+=,-]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/** Builds per-agent setup commands, ~/.cursor/mcp.json snippet, and Cursor install link. */
export function buildAgentSetupCommands(info: McpSetupInfo): AgentSetupCommands {
  const name = info.server_name || "doit";
  const quotedPath = `"${info.executable_path.replace(/"/g, '\\"')}"`;
  const envArg = info.xdg_config_home
    ? ` --env ${quoteIfNeeded(`XDG_CONFIG_HOME=${info.xdg_config_home}`)}`
    : "";

  const serverConfig: {
    command: string;
    args: string[];
    env?: Record<string, string>;
  } = {
    command: info.executable_path,
    args: ["mcp"],
  };
  if (info.xdg_config_home) {
    serverConfig.env = { XDG_CONFIG_HOME: info.xdg_config_home };
  }

  const cursorJson = JSON.stringify({ mcpServers: { [name]: serverConfig } }, null, 2);
  const cursorDeeplink = `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(
    encodeBase64Utf8(JSON.stringify(serverConfig)),
  )}`;

  return {
    claudeCode: `claude mcp add --scope user ${name}${envArg} -- ${quotedPath} mcp`,
    codex: `codex mcp add ${name}${envArg} -- ${quotedPath} mcp`,
    antigravity: `agy mcp add ${name} ${quotedPath} mcp`,
    cursorJson,
    cursorDeeplink,
  };
}
