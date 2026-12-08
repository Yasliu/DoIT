import { useEffect, useState, type ReactNode } from "react";
import { GraphSpec } from "@/registry/default/graph-spec/graph-spec";
import { Keys } from "@/registry/default/keys/keys";
import { AppSettings, DEFAULT_SETTINGS, type DeviceProfile, type McpSetupInfo, settingsChanges, tauriApi } from "../../api/tauriBridge";
import { APP_VERSION } from "../../lib/version";
import { setMarkdownBaseDir } from "../../lib/format";
import { buildAgentSetupCommands } from "../../lib/mcpSetup";
import { BLOCKS_STRUCTURE_SHORTCUT_ROWS, TEXT_MARKS_SHORTCUT_ROWS, applyShortcutSettings } from "../../lib/shortcuts";
import { virtualCloudMountWarning } from "../../lib/storagePath";
import {
  applyPerformanceProfile,
  applyThemeSettings,
  formatDeviceProfileHint,
  isLinux,
  normalizePerformanceMode,
  PERF_MODES,
  PERF_MODE_LABELS,
  platform,
  resolveLowEnd,
  type PerfMode,
} from "../../platform";
import { useMarkdownFlag } from "../../platform/DesignSwitch";
import { ACCENT_IDS, APPEARANCES, Btn, Choices, Field, Frame, Row, Spin, Toggle, accentColors, accentLabel, resolve, themeFromSettings, type Theme } from "../ui";
import { ShortcutField } from "./ShortcutField";

interface SettingsProps {
  onStoragePathChanged: () => void;
}

/** These keys are fixed in the app; they are listed, not edited. */
const APP_SHORTCUTS = [
  { keys: "Ctrl+N", action: "new note" },
  { keys: "Ctrl+D", action: "today's daily note" },
  { keys: "Ctrl+J", action: "shrink to the dock" },
  { keys: "Ctrl+K", action: "search notes", accent: true },
  { keys: "Ctrl+,", action: "settings" },
  { keys: "Ctrl+O", action: "open a file" },
];

const TYPING_SHORTCUTS = [
  { keys: "#", action: "heading, at line start" },
  { keys: "[]", action: "task, at line start" },
  { keys: "@today", action: "task due date (@fri, @YYYY-MM-DD)" },
  { keys: "!high", action: "task priority (!high, !low)" },
  { keys: "#work", action: "tag across shelves" },
  { keys: "1.", action: "numbered list, at line start" },
  { keys: ">", action: "quote, at line start" },
  { keys: ":", action: "definition, under a term" },
  { keys: "`code`", action: "inline code" },
  { keys: "[title](url)", action: "link" },
  { keys: "~~text~~", action: "strikethrough" },
  { keys: "==text==", action: "highlight" },
  { keys: "H~2~O x^2^", action: "subscript, superscript" },
  { keys: "[^1]", action: "footnote, then [^1]: below" },
  { keys: ":name:", action: "emoji" },
  { keys: "Tab", action: "indent, or nest a list line" },
  { keys: "Alt+↑", action: "move a line with its nested lines" },
  { keys: "Tab", action: "next table cell" },
];

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Frame title={title} className="px-6 pb-6 pt-8">
      {action && <span className="absolute right-[2ch] top-0 z-10 -translate-y-1/2 bg-background px-[0.5ch]">{action}</span>}
      {children}
    </Frame>
  );
}

export function Settings({ onStoragePathChanged }: SettingsProps) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [pathInput, setPathInput] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);
  const [version, setVersion] = useState(APP_VERSION);
  const [scan, setScan] = useState<{ busy: boolean; message?: string; failed?: boolean }>({ busy: false });
  const [shortcuts, setShortcuts] = useState<{ supported: boolean | null; quickNoteError?: string; dockError?: string }>({ supported: null });
  const [profile, setProfile] = useState<DeviceProfile | null>(null);
  const [mcpInfo, setMcpInfo] = useState<McpSetupInfo | null>(null);
  const [copiedAgent, setCopiedAgent] = useState<string | null>(null);
  const markdownFlag = useMarkdownFlag();

  useEffect(() => {
    void tauriApi.getSettings().then((res) => {
      setSettings(res);
      setPathInput(res.storage_path);
    });
    void tauriApi.getDeviceProfile().then(setProfile);
    void tauriApi.getMcpSetupInfo().then(setMcpInfo).catch(() => undefined);
    void tauriApi
      .shortcutStatus()
      .then(({ supported, quickNoteError, dockError }) => setShortcuts({ supported, quickNoteError: quickNoteError ?? undefined, dockError: dockError ?? undefined }));
    void import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .then((v) => setVersion(v === "1.2.3" ? APP_VERSION : v))
      .catch(() => undefined);
  }, []);

  /** Every control saves as soon as it changes. */
  const save = (next: AppSettings) => {
    const changes = settingsChanges(settings, next);
    setSettings(next);
    void tauriApi.patchSettings(changes).then(applyShortcutSettings);
  };

  const perfMode = normalizePerformanceMode(settings.performance_mode);
  const desiredLowEnd = resolveLowEnd(perfMode, profile?.low_end_detected ?? false);
  const perfNeedsRestart = profile !== null && desiredLowEnd !== profile.low_end_active;

  const setPerfMode = (mode: PerfMode) => {
    applyPerformanceProfile({ mode, detected: profile?.low_end_detected });
    const updated = { ...settings, performance_mode: mode };
    setSettings(updated);
    void tauriApi.patchSettings({ performance_mode: mode });
  };

  const theme = themeFromSettings(settings);
  const setTheme = (next: Partial<Theme>) => {
    const merged = { ...theme, ...next };
    const updated = { ...settings, palette: merged.accent, appearance: merged.appearance };
    applyThemeSettings(updated);
    save(updated);
  };
  const mode = resolve(theme.appearance);

  const pathChanged = pathInput.trim() !== "" && pathInput.trim() !== settings.storage_path;
  const pathBlockedReason = virtualCloudMountWarning(pathInput);
  const pathWarning = pathError ?? pathBlockedReason;
  const applyPath = async () => {
    try {
      const res = await tauriApi.patchSettings({ storage_path: pathInput.trim() });
      setPathError(null);
      setSettings(res);
      setPathInput(res.storage_path);
      setMarkdownBaseDir(res.storage_path);
      onStoragePathChanged();
    } catch (err: unknown) {
      setPathError(typeof err === "string" ? err : err instanceof Error ? err.message : "Could not use this folder.");
    }
  };

  const rescan = async () => {
    setScan({ busy: true });
    try {
      const res = await tauriApi.scanMarkdownFolder();
      setScan({ busy: false, message: `${res.imported_count} notes found, ${res.skipped_count} files skipped.` });
      onStoragePathChanged();
    } catch (err: any) {
      setScan({ busy: false, failed: true, message: typeof err === "string" ? err : err?.message || "The folder could not be read." });
    }
  };

  /** Saved only once the OS accepts the keys; otherwise the row says why and the old keys stay. */
  const changeShortcut = async (which: "quickNote" | "dock", keys: string) => {
    const failed = which === "quickNote" ? "quickNoteError" : "dockError";
    try {
      setSettings(await (which === "quickNote" ? tauriApi.setQuickNoteShortcut(keys) : tauriApi.setDockShortcut(keys)));
      setShortcuts((prev) => ({ ...prev, supported: true, [failed]: undefined }));
    } catch (err) {
      setShortcuts((prev) => ({ ...prev, supported: true, [failed]: typeof err === "string" ? err : "Those keys can't be used. Try different ones." }));
    }
  };

  const resetShortcuts = () => {
    const reset = { ...settings };
    for (const row of [...TEXT_MARKS_SHORTCUT_ROWS, ...BLOCKS_STRUCTURE_SHORTCUT_ROWS]) (reset as Record<string, unknown>)[row.key] = row.def;
    save(reset);
  };

  const openIssues = () => {
    const url = "https://github.com/Yasliu/DoIT/issues/";
    void import("@tauri-apps/plugin-opener")
      .then(({ openUrl }) => openUrl(url))
      .catch(() => window.open(url, "_blank", "noopener,noreferrer"));
  };

  return (
    <div className="tm-scroll h-full overflow-y-auto" style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}>
      <div data-slot="canvas-stage" className="mx-auto w-full max-w-[800px] px-12 pb-32 pt-12">
        <h1 className="text-[24px] font-semibold leading-tight">Settings</h1>

        <div className="mt-12 space-y-14">
          <Section title="appearance">
            <Row label="accent">
              <Choices
                label="Accent"
                value={theme.accent}
                onChange={(accent) => setTheme({ accent })}
                className="max-w-[46ch] justify-end"
                options={ACCENT_IDS.map((id) => ({ value: id, label: accentLabel(id), lead: <span style={{ color: accentColors(id, mode)[0] }}>█</span> }))}
              />
            </Row>
            <Row label="mode" hint={theme.appearance === "system" ? (isLinux ? "Follows the light or dark style set in GNOME." : "Follows the light or dark mode set in Windows.") : undefined}>
              <Choices label="Mode" value={theme.appearance} onChange={(appearance) => setTheme({ appearance })} options={APPEARANCES.map((a) => ({ value: a, label: a }))} />
            </Row>
          </Section>

          <Section title="notes folder">
            <div className="flex items-center gap-[1.5ch] pt-1">
              <Field
                value={pathInput}
                onChange={(e) => {
                  setPathError(null);
                  setPathInput(e.target.value);
                }}
                onKeyDown={(e) => e.key === "Enter" && pathChanged && !pathBlockedReason && void applyPath()}
                aria-label="Notes folder"
                prompt="~"
                wrapClassName="flex-1"
              />
              {pathChanged && (
                <>
                  <Btn
                    variant="ghost"
                    onClick={() => {
                      setPathInput(settings.storage_path);
                      setPathError(null);
                    }}
                  >
                    revert
                  </Btn>
                  {!pathBlockedReason && (
                    <Btn variant="primary" onClick={() => void applyPath()}>
                      apply
                    </Btn>
                  )}
                </>
              )}
              <Btn
                onClick={async () => {
                  const picked = await tauriApi.selectStorageDirectory();
                  if (picked) {
                    setPathError(null);
                    setPathInput(picked);
                  }
                }}
              >
                browse
              </Btn>
            </div>
            {pathWarning && (
              <p className="mt-2 text-[12px] leading-relaxed text-destructive" role="alert">
                {pathWarning}
                {pathChanged && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="underline decoration-dashed underline-offset-4 hover:text-foreground cursor-pointer"
                      onClick={() => {
                        setPathInput(settings.storage_path);
                        setPathError(null);
                      }}
                    >
                      keep current folder
                    </button>
                  </>
                )}
              </p>
            )}
            <p className="mt-2 text-[12px] leading-relaxed text-graph-muted">
              Tip: point this folder to OneDrive, Dropbox, iCloud Drive, or Syncthing to sync across devices — external updates reload live.
            </p>
            <p className="mt-3">
              <button
                type="button"
                className="text-[13px] text-graph-muted underline decoration-dashed underline-offset-4 hover:text-graph-accent"
                onClick={async () => {
                  const def = await tauriApi.getDefaultStoragePath();
                  if (def) {
                    setPathError(null);
                    setPathInput(def);
                  }
                }}
              >
                use the default folder
              </button>
            </p>
            <Row label="rescan the folder" hint={scan.message && <span className={scan.failed ? "text-destructive" : undefined}>{scan.message}</span>} className="mt-3">
              <Btn onClick={() => void rescan()} disabled={scan.busy} lead={scan.busy ? <Spin /> : "↻"}>
                rescan
              </Btn>
            </Row>
          </Section>

          <Section title="window">
            <Row label="closing the window opens the dock" hint="When off, closing the window quits DoIT.">
              <Toggle label="Closing the window opens the dock" on={settings.dock_on_close ?? true} onChange={(on) => save({ ...settings, dock_on_close: on })} />
            </Row>
          </Section>

          <Section title="performance">
            <Row
              label="low-end device mode"
              hint={
                perfNeedsRestart
                  ? "Restart DoIT to switch the graphics backend."
                  : profile
                    ? formatDeviceProfileHint(profile)
                    : "Automatically tunes rendering for low-VRAM and low-memory hardware."
              }
            >
              {perfNeedsRestart && (
                <Btn variant="primary" onClick={() => void tauriApi.restartApp()}>
                  restart now
                </Btn>
              )}
              <Choices
                label="Low-end device mode"
                value={perfMode}
                onChange={setPerfMode}
                options={PERF_MODES.map((m) => ({ value: m, label: PERF_MODE_LABELS[m].toLowerCase() }))}
              />
            </Row>
          </Section>

          <Section title="reminders">
            <Row label="due-date reminders" hint="Show a daily summary toast when tasks are overdue or due today.">
              <Toggle label="Due-date reminders" on={settings.due_reminders ?? true} onChange={(on) => save({ ...settings, due_reminders: on })} />
            </Row>
          </Section>

          {mcpInfo && (() => {
            const cmds = buildAgentSetupCommands(mcpInfo);
            const copyAgent = (key: string, text: string) => {
              void navigator.clipboard.writeText(text).then(() => {
                setCopiedAgent(key);
                window.setTimeout(() => setCopiedAgent((cur) => (cur === key ? null : cur)), 1800);
              });
            };
            const openCursor = () => {
              void import("@tauri-apps/plugin-opener")
                .then(({ openUrl }) => openUrl(cmds.cursorDeeplink))
                .catch(() => window.open(cmds.cursorDeeplink, "_blank", "noopener,noreferrer"));
            };
            return (
              <Section title="agents">
                <p className="pb-3 text-[13px] text-graph-muted">
                  Let Claude Code, Codex, Cursor or Antigravity read your notes and add notes and tasks.
                </p>
                {mcpInfo.available === false && mcpInfo.unavailable_reason ? (
                  <p className="text-[13px] text-foreground">{mcpInfo.unavailable_reason}</p>
                ) : (
                  <>
                    <Row label="claude code" hint={<code className="break-all text-[12px] text-foreground">{cmds.claudeCode}</code>}>
                      <Btn onClick={() => copyAgent("claude", cmds.claudeCode)}>
                        {copiedAgent === "claude" ? "copied" : "copy"}
                      </Btn>
                    </Row>
                    <Row label="codex" hint={<code className="break-all text-[12px] text-foreground">{cmds.codex}</code>}>
                      <Btn onClick={() => copyAgent("codex", cmds.codex)}>
                        {copiedAgent === "codex" ? "copied" : "copy"}
                      </Btn>
                    </Row>
                    <Row
                      label="antigravity"
                      hint={
                        <code className="break-all text-[12px] text-foreground">
                          {mcpInfo.xdg_config_home
                            ? `${cmds.antigravity} (add XDG_CONFIG_HOME=${mcpInfo.xdg_config_home} in ~/.gemini/config/mcp_config.json)`
                            : cmds.antigravity}
                        </code>
                      }
                    >
                      <Btn onClick={() => copyAgent("agy", cmds.antigravity)}>
                        {copiedAgent === "agy" ? "copied" : "copy"}
                      </Btn>
                    </Row>
                    <Row label="cursor" hint="Add directly to Cursor, or copy ~/.cursor/mcp.json snippet.">
                      <div className="flex flex-wrap items-center gap-[1ch]">
                        <Btn variant="primary" onClick={openCursor}>
                          add to cursor ↗
                        </Btn>
                        <Btn onClick={() => copyAgent("cursor", cmds.cursorJson)}>
                          {copiedAgent === "cursor" ? "copied" : "copy json"}
                        </Btn>
                      </div>
                    </Row>
                    <div className="tm-rule-t mt-3 space-y-1 pt-3 text-[12px] leading-relaxed text-graph-muted">
                      {mcpInfo.install_kind === "appimage" && (
                        <p>If you move or re-download the AppImage, copy this command again.</p>
                      )}
                      <p>
                        For reading only, add <code className="text-foreground">--read-only</code> after{" "}
                        <code className="text-foreground">mcp</code>.
                      </p>
                      <p>Your agent asks before using DoIT until you allow it there.</p>
                      <p>
                        After DoIT updates, reconnect it in your agent (
                        <code className="text-foreground">/mcp</code> in Claude Code).
                      </p>
                    </div>
                  </>
                )}
              </Section>
            );
          })()}

          <Section title="shortcuts">
            {shortcuts.supported === null ? null : shortcuts.supported ? (
              <>
                <Row label="show or hide the dock" hint={<span className={shortcuts.dockError ? "text-destructive" : undefined}>{shortcuts.dockError ?? "Opens the dock from the pill, even from another app. Press again to put it away."}</span>}>
                  {settings.dock_shortcut && (
                    <Btn variant="ghost" onClick={() => void changeShortcut("dock", "")}>
                      off
                    </Btn>
                  )}
                  <ShortcutField value={settings.dock_shortcut ?? ""} def="" onChange={(keys) => void changeShortcut("dock", keys)} />
                </Row>
                <Row label="quick note from anywhere" hint={<span className={shortcuts.quickNoteError ? "text-destructive" : undefined}>{shortcuts.quickNoteError ?? "Opens the dock on your latest note, even from another app. Press again to put it away."}</span>}>
                  {settings.quick_note_shortcut && (
                    <Btn variant="ghost" onClick={() => void changeShortcut("quickNote", "")}>
                      off
                    </Btn>
                  )}
                  <ShortcutField value={settings.quick_note_shortcut ?? ""} def="" onChange={(keys) => void changeShortcut("quickNote", keys)} />
                </Row>
              </>
            ) : (
              <>
                <Row
                  label="show or hide the dock"
                  hint="Your desktop doesn't let apps listen for keys while another app is in front. In your system's keyboard settings, add a custom shortcut that runs: doit --toggle-panel"
                />
                <Row label="quick note from anywhere" hint="The same way, with a custom shortcut that runs: doit --quick-note" />
              </>
            )}
            <div className="mt-4">
              <Keys title="app" bindings={APP_SHORTCUTS} frame="rule" />
            </div>
          </Section>

          <Section
            title="formatting keys"
            action={
              <Btn variant="ghost" onClick={resetShortcuts} className="h-6">
                reset
              </Btn>
            }
          >
            <p className="pb-3 text-[13px] text-graph-muted">Focus a shortcut and press the new keys. Backspace restores the default.</p>
            <div className="grid grid-cols-1 gap-x-[4ch] sm:grid-cols-2">
              {[...TEXT_MARKS_SHORTCUT_ROWS, ...BLOCKS_STRUCTURE_SHORTCUT_ROWS].map((row) => (
                <div key={row.key} className="tm-rule-b flex h-12 items-center justify-between gap-[2ch]">
                  <span className="truncate">{row.label.toLowerCase()}</span>
                  <ShortcutField value={(settings[row.key] as string | undefined) || row.def} def={row.def} onChange={(combo) => save({ ...settings, [row.key]: combo })} />
                </div>
              ))}
            </div>
          </Section>

          <Keys title="markdown as you type" bindings={TYPING_SHORTCUTS} />

          <Section title="experimental">
            <Row
              label={
                <>
                  ILOVEMARKDOWN <span className="ml-[1ch] text-[11px] tracking-wide text-destructive">[ may break ]</span>
                </>
              }
              hint={
                markdownFlag.pending
                  ? "Restart DoIT to switch."
                  : "Turn off to go back to the default look. Takes effect after a restart."
              }
            >
              {markdownFlag.pending && (
                <Btn variant="primary" onClick={markdownFlag.restart}>
                  restart now
                </Btn>
              )}
              <Toggle label="ILOVEMARKDOWN" on={markdownFlag.on} onChange={markdownFlag.set} />
            </Row>
          </Section>

          <GraphSpec
            title="about"
            rows={[
              { label: "version", value: `DoIT ${version}`, accent: true },
              { label: "system", value: platform },
            ]}
          />
          <div className="-mt-6 flex flex-wrap gap-[2ch]">
            <Btn onClick={() => window.dispatchEvent(new CustomEvent("doit:check-updates"))}>check for updates</Btn>
            <Btn onClick={() => window.dispatchEvent(new CustomEvent("doit:show-release-log"))}>what's new</Btn>
            <Btn onClick={openIssues}>report a problem ↗</Btn>
          </div>
        </div>
      </div>
    </div>
  );
}
