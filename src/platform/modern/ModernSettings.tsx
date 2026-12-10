import { useEffect, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeftIcon as ArrowLeft,
  CheckIcon as Check,
  CaretRightIcon as ChevronRight,
  CopyIcon as Copy,
  ArrowSquareOutIcon as ExternalLink,
  FolderOpenIcon as FolderOpen,
  MonitorIcon as Monitor,
  MoonIcon as Moon,
  ArrowsClockwiseIcon as RefreshCw,
  SparkleIcon as Sparkles,
  SunIcon as Sun,
  XIcon as X,
} from "@phosphor-icons/react";
import { CURRENT_VERSION } from "../../App";
import { AppSettings, DEFAULT_SETTINGS, type DeviceProfile, isTauri, type McpSetupInfo, settingsChanges, tauriApi, WRITING_CONFIG_EVENT } from "../../api/tauriBridge";
import { BLOCKS_STRUCTURE_SHORTCUT_ROWS, TEXT_MARKS_SHORTCUT_ROWS } from "../../lib/shortcuts";
import { ShortcutField } from "../../components/ShortcutField";
import { setMarkdownBaseDir } from "../../lib/format";
import { buildAgentSetupCommands } from "../../lib/mcpSetup";
import { applyShortcutSettings } from "../../lib/shortcuts";
import { virtualCloudMountWarning } from "../../lib/storagePath";
import { cx } from "../../lib/text";
import { WRITING_DIALECTS, WRITING_DIALECT_LABELS, parseVocabularyInput, writingConfigFromSettings } from "../../lib/writingCheck";
import {
  applyPerformanceProfile,
  applyThemeSettings,
  formatDeviceProfileHint,
  isLinux,
  normalizePerformanceMode,
  PERF_MODES,
  PERF_MODE_LABELS,
  resolveLowEnd,
  type PerfMode,
} from "..";
import {
  APPEARANCES,
  type Appearance,
  type ModernTheme,
  PALETTE_IDS,
  type PaletteId,
  paletteLabel,
  paletteSwatch,
  themeFromSettings,
} from "./theme";

interface ModernSettingsProps {
  onBack: () => void;
  onStoragePathChanged: () => void;
}

/** These keys are fixed in the app; they are listed, not edited. */
const APP_SHORTCUTS = [
  { label: "New note", keys: "Ctrl+N" },
  { label: "Today's daily note", keys: "Ctrl+D" },
  { label: "Switch to Docking Mode", keys: "Ctrl+J" },
  { label: "Search notes", keys: "Ctrl+K" },
  { label: "Settings", keys: "Ctrl+," },
  { label: "Open a file", keys: "Ctrl+O" },
];

const TYPING_SHORTCUTS = [
  { label: "Heading", keys: "# at line start" },
  { label: "Task", keys: "[] at line start" },
  { label: "Task due date", keys: "@today, @fri, @YYYY-MM-DD" },
  { label: "Task priority", keys: "!high, !low" },
  { label: "Tag across shelves", keys: "#work" },
  { label: "Numbered list", keys: "1. at line start" },
  { label: "Quote", keys: "> at line start" },
  { label: "Definition", keys: ": under a term" },
  { label: "Inline code", keys: "`code`" },
  { label: "Link", keys: "[title](url)" },
  { label: "Strikethrough", keys: "~~text~~" },
  { label: "Highlight", keys: "==text==" },
  { label: "Subscript, superscript", keys: "H~2~O, x^2^" },
  { label: "Footnote", keys: "[^1] and [^1]:" },
  { label: "Emoji", keys: ":name:" },
  { label: "Indent text or nest list lines", keys: "Tab, Shift+Tab" },
  { label: "Move a line with its nested lines", keys: "Alt+↑, Alt+↓" },
  { label: "Link selected text", keys: "Paste a web address" },
  { label: "Spelling & grammar quick fix", keys: "Ctrl+." },
  { label: "Next table cell", keys: "Tab" },
  { label: "Leave a table", keys: "Enter on an empty row" },
];

const APPEARANCE_ICONS = { system: Monitor, light: Sun, dark: Moon } as const;
const APPEARANCE_LABELS: Record<Appearance, string> = { system: "System", light: "Light", dark: "Dark" };

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-8 first:mt-0">
      <div className="mb-2 flex h-7 items-center justify-between px-1">
        <h2 className="text-[13px] font-semibold text-ink-1">{title}</h2>
        {action}
      </div>
      <div className="overflow-hidden rounded-[var(--r-xl)] border border-[var(--l-border)] bg-[var(--l-surface)] shadow-[var(--shadow-xs)]">
        {children}
      </div>
    </section>
  );
}

function Row({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-6 border-t border-[var(--l-border)] px-4 py-2.5 first:border-t-0">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-ink-1">{label}</div>
        {hint && <div className="mt-0.5 text-[12px] leading-[18px] text-ink-3">{hint}</div>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      data-on={on}
      className="ui-switch group relative h-5 w-9 shrink-0 rounded-[var(--r-full)] transition-colors duration-200"
    >
      <span className="ui-switch-thumb absolute size-4 rounded-[var(--r-full)] transition-transform duration-200 ease-[var(--ease-out)]" />
    </button>
  );
}

function Keys({ keys }: { keys: string }) {
  return <kbd className="whitespace-nowrap">{keys}</kbd>;
}

function ThemeCard({ id, selected, appearance, onSelect }: { id: PaletteId; selected: boolean; appearance: "light" | "dark"; onSelect: () => void }) {
  const s = paletteSwatch(id, appearance);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cx(
        "group flex flex-col gap-2 rounded-[var(--r-lg)] p-1.5 text-left transition-colors duration-150",
        selected ? "bg-[var(--hover)]" : "hover:bg-[var(--hover)]",
      )}
    >
      <span
        className={cx(
          "relative flex h-16 w-full overflow-hidden rounded-[var(--r-md)] border transition-[border-color,box-shadow] duration-150",
          selected ? "border-[var(--l-accent)] shadow-[0_0_0_1px_var(--l-accent)]" : "border-[var(--line-strong)]",
        )}
        style={{ backgroundColor: s.canvas }}
      >
        <span className="w-1/4" style={{ backgroundColor: s.surface }} />
        <span className="flex flex-1 flex-col gap-1.5 p-2.5">
          <span className="h-1.5 w-3/5 rounded-[var(--r-full)]" style={{ backgroundColor: s.text, opacity: 0.85 }} />
          <span className="h-1.5 w-2/5 rounded-[var(--r-full)]" style={{ backgroundColor: s.text, opacity: 0.35 }} />
          <span className="mt-auto h-3 w-8 rounded-[var(--r-xs)]" style={{ backgroundColor: s.accent }} />
        </span>
      </span>
      <span className="flex items-center gap-1.5 px-0.5 text-[12.5px] font-medium text-ink-2">
        {paletteLabel(id)}
        {selected && <Check size={13} className="text-[var(--l-accent)]" />}
      </span>
    </button>
  );
}

export function ModernSettings({ onBack, onStoragePathChanged }: ModernSettingsProps) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [pathInput, setPathInput] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);
  const [version, setVersion] = useState(CURRENT_VERSION);
  const [scan, setScan] = useState<{ busy: boolean; message?: string; failed?: boolean }>({ busy: false });
  const [typingOpen, setTypingOpen] = useState(false);
  const [resolvedDark, setResolvedDark] = useState(document.documentElement.dataset.appearance === "dark");
  const [shortcuts, setShortcuts] = useState<{ supported: boolean | null; quickNoteError?: string; dockError?: string }>({ supported: null });
  const [profile, setProfile] = useState<DeviceProfile | null>(null);
  const [mcpInfo, setMcpInfo] = useState<McpSetupInfo | null>(null);
  const [copiedAgent, setCopiedAgent] = useState<string | null>(null);
  const [vocab, setVocab] = useState<string[]>([]);
  const [vocabInput, setVocabInput] = useState("");
  const [vocabFilter, setVocabFilter] = useState("");

  useEffect(() => {
    let alive = true;
    void tauriApi.getSettings().then((res) => {
      if (!alive) return;
      setSettings(res);
      setPathInput(res.storage_path);
    });
    const loadVocab = () => {
      void tauriApi
        .getVocabulary()
        .then((list) => {
          if (alive) setVocab(list);
        })
        .catch(() => undefined);
    };
    loadVocab();
    window.addEventListener(WRITING_CONFIG_EVENT, loadVocab);

    let unlistenWriting: (() => void) | null = null;
    if (isTauri()) {
      void import("@tauri-apps/api/event")
        .then(({ listen }) => listen("writing-config-changed", loadVocab))
        .then((fn) => {
          if (alive) unlistenWriting = fn;
          else fn();
        })
        .catch(() => undefined);
    }

    void tauriApi.getDeviceProfile().then((p) => alive && setProfile(p));
    void tauriApi.getMcpSetupInfo().then((m) => alive && setMcpInfo(m)).catch(() => undefined);
    void tauriApi
      .shortcutStatus()
      .then(({ supported, quickNoteError, dockError }) => {
        if (alive) setShortcuts({ supported, quickNoteError: quickNoteError ?? undefined, dockError: dockError ?? undefined });
      });
    void import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .then((v) => {
        if (alive) setVersion(v === "1.2.3" ? CURRENT_VERSION : v);
      })
      .catch(() => undefined);
    const observer = new MutationObserver(() => setResolvedDark(document.documentElement.dataset.appearance === "dark"));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-appearance"] });
    return () => {
      alive = false;
      window.removeEventListener(WRITING_CONFIG_EVENT, loadVocab);
      unlistenWriting?.();
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [data-slot="shortcut-field"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  /** Every control saves as soon as it changes. */
  const save = (next: AppSettings) => {
    const changes = settingsChanges(settings, next);
    setSettings(next);
    void tauriApi.patchSettings(changes).then(applyShortcutSettings);
  };

  const theme = themeFromSettings(settings);
  const { palette, appearance } = theme;
  const setTheme = (next: Partial<ModernTheme>) => {
    const updated = { ...settings, ...theme, ...next };
    applyThemeSettings(updated);
    save(updated);
  };

  const perfMode = normalizePerformanceMode(settings.performance_mode);
  const desiredLowEnd = resolveLowEnd(perfMode, profile?.low_end_detected ?? false);
  const perfNeedsRestart = profile !== null && desiredLowEnd !== profile.low_end_active;
  const glassNeedsRestart = Boolean(profile?.window_opaque && theme.glass);

  const setPerfMode = (mode: PerfMode) => {
    applyPerformanceProfile({ mode, detected: profile?.low_end_detected });
    const updated = { ...settings, performance_mode: mode };
    setSettings(updated);
    void tauriApi.patchSettings({ performance_mode: mode });
  };

  const writing = writingConfigFromSettings(settings);
  const filteredVocab = vocabFilter.trim()
    ? vocab.filter((w) => w.toLowerCase().includes(vocabFilter.trim().toLowerCase()))
    : vocab;

  const addVocab = async () => {
    const words = parseVocabularyInput(vocabInput);
    if (words.length === 0) return;
    setVocabInput("");
    try {
      setVocab(await tauriApi.addVocabularyWords(words));
    } catch {
      /* ignore */
    }
  };

  const removeVocab = async (word: string) => {
    try {
      setVocab(await tauriApi.removeVocabularyWord(word));
    } catch {
      /* ignore */
    }
  };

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
    for (const row of [...TEXT_MARKS_SHORTCUT_ROWS, ...BLOCKS_STRUCTURE_SHORTCUT_ROWS]) {
      (reset as Record<string, unknown>)[row.key] = row.def;
    }
    save(reset);
  };

  const agentCmds = mcpInfo ? buildAgentSetupCommands(mcpInfo) : null;
  const copyAgentText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedAgent(key);
      window.setTimeout(() => setCopiedAgent((cur) => (cur === key ? null : cur)), 1800);
    });
  };
  const openCursorInstall = () => {
    if (!agentCmds) return;
    void import("@tauri-apps/plugin-opener")
      .then(({ openUrl }) => openUrl(agentCmds.cursorDeeplink))
      .catch(() => window.open(agentCmds.cursorDeeplink, "_blank", "noopener,noreferrer"));
  };

  const openIssues = () => {
    const url = "https://github.com/Yasliu/DoIT/issues/";
    void import("@tauri-apps/plugin-opener")
      .then(({ openUrl }) => openUrl(url))
      .catch(() => window.open(url, "_blank", "noopener,noreferrer"));
  };

  return (
    <div data-slot="canvas-stage" className="mx-auto w-full max-w-[680px] px-6 pb-24">
      <header className="ui-page-header sticky top-0 z-20 -mx-6 flex h-14 items-center gap-2 bg-[var(--l-canvas)] px-6">
        <button type="button" onClick={onBack} className="ghost -ml-2" aria-label="Back to notes">
          <ArrowLeft size={16} />
          Notes
        </button>
        <h1 className="text-[15px] font-semibold text-ink-1">Settings</h1>
      </header>

      <div className="pt-2">
        <Section title="Appearance">
          <div className="grid grid-cols-4 gap-1 p-2">
            {PALETTE_IDS.map((id) => (
              <ThemeCard
                key={id}
                id={id}
                selected={id === palette}
                appearance={resolvedDark ? "dark" : "light"}
                onSelect={() => setTheme({ palette: id })}
              />
            ))}
          </div>
          <Row label="Mode" hint={appearance === "system" ? (isLinux ? "Follows the light or dark style set in GNOME." : "Follows the light or dark mode set in Windows.") : undefined}>
            <div
              role="radiogroup"
              aria-label="Mode"
              data-slot="segmented"
              className="flex rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--l-canvas)] p-0.5"
            >
              {APPEARANCES.map((value) => {
                const Icon = APPEARANCE_ICONS[value];
                const on = value === appearance;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setTheme({ appearance: value })}
                    className={cx(
                      "relative flex h-7 items-center gap-1.5 rounded-[var(--r-sm)] px-2.5 text-[12.5px] font-medium transition-colors duration-150",
                      on ? "text-ink-1" : "hover:text-ink-1",
                    )}
                  >
                    {on && (
                      <motion.span
                        layoutId="mode-thumb"
                        className="ui-segmented-thumb absolute inset-0 rounded-[var(--r-sm)]"
                        transition={{ type: "spring", duration: 0.3, bounce: 0.1 }}
                      />
                    )}
                    <Icon size={14} className="relative" />
                    <span className="relative">{APPEARANCE_LABELS[value]}</span>
                  </button>
                );
              })}
            </div>
          </Row>
          <Row
            label="Glass"
            hint={
              glassNeedsRestart
                ? "Restart DoIT to enable window transparency for Glass."
                : "The desktop shows through the window, with a fine grain. Works with every theme."
            }
          >
            {glassNeedsRestart && (
              <button type="button" className="btn" data-variant="primary" onClick={() => void tauriApi.restartApp()}>
                Restart now
              </button>
            )}
            <Switch label="Glass" on={theme.glass} onChange={(glass) => setTheme({ glass })} />
          </Row>
          <Row label="Boxy" hint="Square corners and hairline edges instead of soft shadows. Works with every theme.">
            <Switch label="Boxy" on={theme.boxy} onChange={(boxy) => setTheme({ boxy })} />
          </Row>
        </Section>

        <Section title="Notes folder">
          <div className="flex items-center gap-2 px-4 pb-3 pt-3.5">
            <input
              type="text"
              value={pathInput}
              onChange={(e) => {
                setPathError(null);
                setPathInput(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && pathChanged && !pathBlockedReason) void applyPath();
              }}
              spellCheck={false}
              aria-label="Notes folder"
              className="h-8 min-w-0 flex-1 rounded-[var(--r-md)] border border-[var(--l-border)] bg-[var(--l-canvas)] px-2.5 font-mono text-[12.5px] text-ink-1 [font-variant-ligatures:none] focus:border-[color-mix(in_oklab,var(--l-focus)_60%,var(--l-border))]"
            />
            {pathChanged && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPathInput(settings.storage_path);
                    setPathError(null);
                  }}
                  className="ghost"
                >
                  Revert
                </button>
                {!pathBlockedReason && (
                  <button type="button" onClick={() => void applyPath()} className="btn" data-variant="primary">
                    Apply
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const picked = await tauriApi.selectStorageDirectory();
                if (picked) {
                  setPathError(null);
                  setPathInput(picked);
                }
              }}
            >
              <FolderOpen size={15} />
              Browse
            </button>
          </div>
          {pathWarning && (
            <p className="px-4 pb-2.5 text-[12px] leading-[18px] text-red-500" role="alert">
              {pathWarning}
              {pathChanged && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="font-medium underline underline-offset-[3px] hover:opacity-80 cursor-pointer"
                    onClick={() => {
                      setPathInput(settings.storage_path);
                      setPathError(null);
                    }}
                  >
                    Keep current folder
                  </button>
                </>
              )}
            </p>
          )}
          <p className="px-4 pb-3.5 text-[12px] leading-[18px] text-ink-3">
            Each note is a Markdown file in this folder. Point it to a synced folder (OneDrive, Dropbox, iCloud Drive, or Syncthing) to keep notes synced across devices — external edits reload automatically.{" "}
            <button
              type="button"
              className="font-medium text-ink-2 underline decoration-[var(--l-border)] underline-offset-[3px] hover:text-ink-1"
              onClick={async () => {
                const def = await tauriApi.getDefaultStoragePath();
                if (def) {
                  setPathError(null);
                  setPathInput(def);
                }
              }}
            >
              Use the default folder
            </button>
          </p>
          <Row label="Rescan the folder" hint={scan.message}>
            <button type="button" className="btn" onClick={() => void rescan()} disabled={scan.busy}>
              <RefreshCw size={14} className={scan.busy ? "animate-spin" : undefined} />
              Rescan
            </button>
          </Row>
        </Section>

        <Section title="Window">
          <Row label="Closing the window opens Docking Mode" hint="When off, closing the window quits DoIT.">
            <Switch
              label="Closing the window opens Docking Mode"
              on={settings.dock_on_close ?? true}
              onChange={(on) => save({ ...settings, dock_on_close: on })}
            />
          </Row>
        </Section>

        <Section title="Performance">
          <Row
            label="Low-end device mode"
            hint={
              perfNeedsRestart
                ? "Restart DoIT to switch the graphics backend."
                : profile
                  ? formatDeviceProfileHint(profile)
                  : "Automatically tunes rendering for low-VRAM and low-memory hardware."
            }
          >
            {perfNeedsRestart && (
              <button type="button" className="btn" data-variant="primary" onClick={() => void tauriApi.restartApp()}>
                Restart now
              </button>
            )}
            <div
              role="radiogroup"
              aria-label="Low-end device mode"
              data-slot="segmented"
              className="flex rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--l-canvas)] p-0.5"
            >
              {PERF_MODES.map((value) => {
                const on = value === perfMode;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setPerfMode(value)}
                    className={cx(
                      "relative flex h-7 items-center rounded-[var(--r-sm)] px-2.5 text-[12.5px] font-medium transition-colors duration-150",
                      on ? "text-ink-1" : "hover:text-ink-1",
                    )}
                  >
                    {on && (
                      <motion.span
                        layoutId="perf-thumb"
                        className="ui-segmented-thumb absolute inset-0 rounded-[var(--r-sm)]"
                        transition={{ type: "spring", duration: 0.3, bounce: 0.1 }}
                      />
                    )}
                    <span className="relative">{PERF_MODE_LABELS[value]}</span>
                  </button>
                );
              })}
            </div>
          </Row>
        </Section>

        <Section title="Reminders">
          <Row label="Due-date reminders" hint="Show a daily summary toast when tasks are overdue or due today.">
            <Switch
              label="Due-date reminders"
              on={settings.due_reminders ?? true}
              onChange={(on) => save({ ...settings, due_reminders: on })}
            />
          </Row>
        </Section>

        <Section title="Writing">
          <Row
            label="Spelling & grammar check"
            hint="Underline spelling and grammar mistakes in Markdown notes. Off by default."
          >
            <Switch
              label="Spelling & grammar check"
              on={writing.enabled}
              onChange={(on) => save({ ...settings, writing_checks_enabled: on })}
            />
          </Row>
          {writing.enabled && (
            <>
              <Row label="Spelling underlines" hint="Highlight unrecognized or misspelled words.">
                <Switch
                  label="Spelling underlines"
                  on={writing.spelling}
                  onChange={(on) => save({ ...settings, writing_check_spelling: on })}
                />
              </Row>
              <Row label="Grammar underlines" hint="Highlight grammar, repetition, and word-choice issues.">
                <Switch
                  label="Grammar underlines"
                  on={writing.grammar}
                  onChange={(on) => save({ ...settings, writing_check_grammar: on })}
                />
              </Row>
              <Row label="English dialect" hint="Chooses spelling conventions such as color vs. colour.">
                <div
                  role="radiogroup"
                  aria-label="English dialect"
                  data-slot="segmented"
                  className="flex rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--l-canvas)] p-0.5"
                >
                  {WRITING_DIALECTS.map((value) => {
                    const on = value === writing.dialect;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => save({ ...settings, writing_dialect: value })}
                        className={cx(
                          "relative flex h-7 items-center rounded-[var(--r-sm)] px-2.5 text-[12px] font-medium transition-colors duration-150",
                          on ? "text-ink-1" : "hover:text-ink-1",
                        )}
                      >
                        {on && (
                          <motion.span
                            layoutId="writing-dialect-thumb"
                            className="ui-segmented-thumb absolute inset-0 rounded-[var(--r-sm)]"
                            transition={{ type: "spring", duration: 0.3, bounce: 0.1 }}
                          />
                        )}
                        <span className="relative">{WRITING_DIALECT_LABELS[value]}</span>
                      </button>
                    );
                  })}
                </div>
              </Row>
              <div className="border-t border-[var(--l-border)] px-4 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="text-[13px] font-medium text-ink-1">Custom vocabulary</div>
                  <span className="text-[11.5px] text-ink-3">
                    {vocab.length === 1 ? "1 word" : `${vocab.length} words`}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] leading-[18px] text-ink-3">
                  Words added here won&apos;t be underlined. Separate multiple words with commas.
                </p>
                <div className="mt-2.5 flex items-center gap-2">
                  <input
                    type="text"
                    value={vocabInput}
                    onChange={(e) => setVocabInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void addVocab();
                      }
                    }}
                    spellCheck={false}
                    aria-label="Add custom vocabulary word"
                    placeholder="Add a word or comma-separated list…"
                    className="h-8 min-w-0 flex-1 rounded-[var(--r-md)] border border-[var(--l-border)] bg-[var(--l-canvas)] px-2.5 font-mono text-[12.5px] text-ink-1 [font-variant-ligatures:none] focus:border-[color-mix(in_oklab,var(--l-focus)_60%,var(--l-border))]"
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={parseVocabularyInput(vocabInput).length === 0}
                    onClick={() => void addVocab()}
                  >
                    Add
                  </button>
                </div>
                {vocab.length > 8 && (
                  <input
                    type="text"
                    value={vocabFilter}
                    onChange={(e) => setVocabFilter(e.target.value)}
                    spellCheck={false}
                    aria-label="Filter custom vocabulary"
                    placeholder="Filter vocabulary…"
                    className="mt-2 h-7 w-full rounded-[var(--r-md)] border border-[var(--l-border)] bg-[var(--l-canvas)] px-2.5 text-[12px] text-ink-1 focus:border-[color-mix(in_oklab,var(--l-focus)_60%,var(--l-border))]"
                  />
                )}
                {vocab.length > 0 ? (
                  <div className="mt-2.5 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {filteredVocab.map((word) => (
                      <span key={word} className="writing-vocab-chip">
                        <span className="truncate">{word}</span>
                        <button
                          type="button"
                          onClick={() => void removeVocab(word)}
                          aria-label={`Remove ${word}`}
                          className="rounded p-0.5 text-ink-3 hover:bg-[var(--hover)] hover:text-ink-1"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2.5 text-[12px] text-ink-3">
                    No custom words yet. Right-click an underlined word or press <code className="font-mono text-ink-2">Ctrl+.</code> while writing to add one.
                  </p>
                )}
              </div>
            </>
          )}
        </Section>

        {agentCmds && (
          <Section title="Agents">
            <div className="px-4 py-3 text-[12px] leading-[18px] text-ink-3">
              Let an agent read your notes, add notes and tasks, and make or delete shelves.
            </div>
            {mcpInfo?.available === false && mcpInfo.unavailable_reason ? (
              <div className="border-t border-[var(--l-border)] px-4 py-3 text-[12px] text-ink-2">
                {mcpInfo.unavailable_reason}
              </div>
            ) : (
              <>
                <Row
                  label="Claude Code"
                  hint={<code className="break-all font-mono text-[11.5px] text-ink-2">{agentCmds.claudeCode}</code>}
                >
                  <button
                    type="button"
                    className="btn"
                    onClick={() => copyAgentText("claude", agentCmds.claudeCode)}
                  >
                    {copiedAgent === "claude" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedAgent === "claude" ? "Copied" : "Copy"}
                  </button>
                </Row>
                <Row
                  label="Codex"
                  hint={<code className="break-all font-mono text-[11.5px] text-ink-2">{agentCmds.codex}</code>}
                >
                  <button
                    type="button"
                    className="btn"
                    onClick={() => copyAgentText("codex", agentCmds.codex)}
                  >
                    {copiedAgent === "codex" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedAgent === "codex" ? "Copied" : "Copy"}
                  </button>
                </Row>
                <Row
                  label="Antigravity"
                  hint={
                    <code className="break-all font-mono text-[11.5px] text-ink-2">{agentCmds.antigravity}</code>
                  }
                >
                  <button
                    type="button"
                    className="btn"
                    onClick={() => copyAgentText("agy", agentCmds.antigravity)}
                  >
                    {copiedAgent === "agy" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedAgent === "agy" ? "Copied" : "Copy"}
                  </button>
                </Row>
                <Row
                  label="Cursor"
                  hint="The JSON goes in ~/.cursor/mcp.json."
                >
                  <button
                    type="button"
                    className="btn"
                    data-variant="primary"
                    onClick={openCursorInstall}
                  >
                    <ExternalLink size={14} />
                    Add to Cursor
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => copyAgentText("cursor", agentCmds.cursorJson)}
                  >
                    {copiedAgent === "cursor" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedAgent === "cursor" ? "Copied" : "Copy JSON"}
                  </button>
                </Row>
                <div className="space-y-1 border-t border-[var(--l-border)] px-4 py-3 text-[12px] leading-[18px] text-ink-3">
                  {mcpInfo?.install_kind === "appimage" && (
                    <p>If you move or re-download the AppImage, copy this command again.</p>
                  )}
                  <p>
                    For reading only, add <code className="font-mono text-ink-2">--read-only</code> after{" "}
                    <code className="font-mono text-ink-2">mcp</code>.
                  </p>
                  <p>
                    After DoIT updates, reconnect it in your agent (
                    <code className="font-mono text-ink-2">/mcp</code> in Claude Code).
                  </p>
                </div>
              </>
            )}
          </Section>
        )}

        <Section title="App shortcuts">
          {shortcuts.supported === null ? null : shortcuts.supported ? (
            <>
              <Row label="Show or hide the dock" hint={shortcuts.dockError ?? "Opens the dock from the pill, even from another app. Press again to put it away."}>
                {settings.dock_shortcut && (
                  <button type="button" className="ghost !h-7 text-[12px]" onClick={() => void changeShortcut("dock", "")}>
                    Turn off
                  </button>
                )}
                <ShortcutField value={settings.dock_shortcut ?? ""} def="" onChange={(keys) => void changeShortcut("dock", keys)} />
              </Row>
              <Row
                label="Quick note from anywhere"
                hint={shortcuts.quickNoteError ?? "Opens the dock on your latest note, even from another app. Press again to put it away."}
              >
                {settings.quick_note_shortcut && (
                  <button type="button" className="ghost !h-7 text-[12px]" onClick={() => void changeShortcut("quickNote", "")}>
                    Turn off
                  </button>
                )}
                <ShortcutField value={settings.quick_note_shortcut ?? ""} def="" onChange={(keys) => void changeShortcut("quickNote", keys)} />
              </Row>
            </>
          ) : (
            <>
              <Row
                label="Show or hide the dock"
                hint="Your desktop doesn't let apps listen for keys while another app is in front. In your system's keyboard settings, add a custom shortcut that runs: doit --toggle-panel"
              />
              <Row
                label="Quick note from anywhere"
                hint="The same way, with a custom shortcut that runs: doit --quick-note"
              />
            </>
          )}
          {APP_SHORTCUTS.map((row) => (
            <Row key={row.label} label={row.label}>
              <Keys keys={row.keys} />
            </Row>
          ))}
        </Section>

        <Section
          title="Formatting shortcuts"
          action={
            <button type="button" className="ghost !h-7 text-[12px]" onClick={resetShortcuts}>
              Reset
            </button>
          }
        >
          <p className="px-4 pt-3 text-[12px] leading-[18px] text-ink-3">
            Click a shortcut, then press the new keys. Backspace restores the default.
          </p>
          <div className="grid grid-cols-2 gap-x-6 px-4 pb-2 pt-1">
            {[...TEXT_MARKS_SHORTCUT_ROWS, ...BLOCKS_STRUCTURE_SHORTCUT_ROWS].map((row) => (
              <div key={row.key} className="flex h-10 items-center justify-between gap-3 border-b border-[var(--l-border)] last:border-b-0 [&:nth-last-child(2):nth-child(odd)]:border-b-0">
                <span className="truncate text-[13px] text-ink-2">{row.label}</span>
                <ShortcutField
                  value={(settings[row.key] as string | undefined) || row.def}
                  def={row.def}
                  onChange={(combo) => save({ ...settings, [row.key]: combo })}
                />
              </div>
            ))}
          </div>
        </Section>

        <Section title="Markdown as you type">
          <button
            type="button"
            onClick={() => setTypingOpen((v) => !v)}
            aria-expanded={typingOpen}
            className="flex h-11 w-full items-center gap-2 px-4 text-left text-[13px] font-medium text-ink-1 hover:bg-[var(--hover)]"
          >
            <ChevronRight
              size={15}
              className="text-ink-3 transition-transform duration-200 ease-[var(--ease-out)]"
              style={{ transform: typingOpen ? "rotate(90deg)" : "none" }}
            />
            {typingOpen ? "Hide the syntax list" : `Show ${TYPING_SHORTCUTS.length} typing shortcuts`}
          </button>
          <div
            className="grid transition-[grid-template-rows] duration-200 ease-[var(--ease-out)]"
            style={{ gridTemplateRows: typingOpen ? "1fr" : "0fr" }}
          >
            <div className="min-h-0 overflow-hidden">
              {TYPING_SHORTCUTS.map((row) => (
                <Row key={row.label} label={row.label}>
                  <Keys keys={row.keys} />
                </Row>
              ))}
            </div>
          </div>
        </Section>

        <Section title="About">
          <Row label={`DoIT ${version}`} hint="Updates are checked in the background.">
            <button type="button" className="btn" onClick={() => window.dispatchEvent(new CustomEvent("doit:check-updates"))}>
              Check for updates
            </button>
          </Row>
          <Row label="What's new" hint="See what was added and fixed in the latest update.">
            <button type="button" className="btn" onClick={() => window.dispatchEvent(new CustomEvent("doit:show-release-log"))}>
              <Sparkles size={14} />
              What&apos;s new
            </button>
          </Row>
          <Row label="Report a problem" hint="Opens the issue tracker on GitHub.">
            <button type="button" className="btn" onClick={openIssues}>
              <ExternalLink size={14} />
              Open
            </button>
          </Row>
        </Section>
      </div>
    </div>
  );
}
