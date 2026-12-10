import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri, tauriApi, WRITING_CONFIG_EVENT, type WritingLint } from "../api/tauriBridge";
import {
  applyLintReplacement,
  computeUnderlineRects,
  extractEditableBlocks,
  findLintAtSelection,
  hitTestResolvedLints,
  isResolvedLintStillValid,
  resolveLintRange,
  toWritingRequestInputs,
  writingConfigFromSettings,
  type ResolvedLint,
  type UnderlineRect,
  type WritingConfig,
} from "../lib/writingCheck";

export interface WritingMenuState {
  x: number;
  y: number;
  lint?: ResolvedLint;
  selectedWord?: string;
}

interface UseWritingCheckOptions {
  noteId: string | null;
  enabledForNote: boolean;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  syncVersion: number;
  onMutated: () => void;
}

const DEFAULT_WRITING_CONFIG: WritingConfig = writingConfigFromSettings(null);
const EDIT_DEBOUNCE_MS = 350;
const RENDER_SETTLE_MS = 60;

export function useWritingCheck({
  noteId,
  enabledForNote,
  bodyRef,
  syncVersion,
  onMutated,
}: UseWritingCheckOptions) {
  const [config, setConfig] = useState<WritingConfig>(DEFAULT_WRITING_CONFIG);
  const [configVersion, setConfigVersion] = useState(0);
  const [underlines, setUnderlines] = useState<UnderlineRect[]>([]);
  const [menu, setMenu] = useState<WritingMenuState | null>(null);

  const resolvedRef = useRef<ResolvedLint[]>([]);
  const ignoredRef = useRef<Set<string>>(new Set());
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);

  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  const enabledForNoteRef = useRef(enabledForNote);
  enabledForNoteRef.current = enabledForNote;
  const configRef = useRef(config);
  configRef.current = config;
  const onMutatedRef = useRef(onMutated);
  onMutatedRef.current = onMutated;

  const active = Boolean(enabledForNote && config.enabled && (config.spelling || config.grammar));
  const activeRef = useRef(active);
  activeRef.current = active;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearRaf = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const recomputeRects = useCallback(() => {
    clearRaf();
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const body = bodyRef.current;
      if (!activeRef.current || !body || !body.isConnected) {
        resolvedRef.current = [];
        setUnderlines((prev) => (prev.length === 0 ? prev : []));
        return;
      }
      const nextResolved = resolvedRef.current.filter(isResolvedLintStillValid);
      resolvedRef.current = nextResolved;
      setUnderlines(computeUnderlineRects(body, nextResolved));
    });
  }, [bodyRef, clearRaf]);

  const clearAll = useCallback(() => {
    clearTimer();
    clearRaf();
    requestSeqRef.current += 1;
    resolvedRef.current = [];
    setUnderlines((prev) => (prev.length === 0 ? prev : []));
    setMenu(null);
  }, [clearRaf, clearTimer]);

  const runCheckNow = useCallback(async () => {
    const body = bodyRef.current;
    const cfg = configRef.current;
    const targetNoteId = noteIdRef.current;
    if (!activeRef.current || !body || !body.isConnected || !targetNoteId) {
      clearAll();
      return;
    }

    const blocks = extractEditableBlocks(body);
    if (blocks.length === 0) {
      resolvedRef.current = [];
      setUnderlines((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const seq = ++requestSeqRef.current;
    let lints: WritingLint[] = [];
    try {
      lints = (await tauriApi.checkWriting?.({
        blocks: toWritingRequestInputs(blocks),
        spelling: cfg.spelling,
        grammar: cfg.grammar,
        dialect: cfg.dialect,
      })) ?? [];
    } catch {
      return;
    }

    if (
      seq !== requestSeqRef.current ||
      !activeRef.current ||
      noteIdRef.current !== targetNoteId ||
      bodyRef.current !== body ||
      !body.isConnected
    ) {
      return;
    }

    const blockMap = new Map(blocks.map((b) => [b.blockId, b]));
    const nextResolved: ResolvedLint[] = [];
    for (const lint of lints) {
      const ignoreKey = `${targetNoteId}:${lint.kind}:${lint.text.toLowerCase()}`;
      if (ignoredRef.current.has(ignoreKey)) continue;
      const block = blockMap.get(lint.block_id);
      if (!block) continue;
      const range = resolveLintRange(block, lint);
      if (!range) continue;
      nextResolved.push({ lint, range });
    }

    resolvedRef.current = nextResolved;
    setUnderlines(computeUnderlineRects(body, nextResolved));
  }, [bodyRef, clearAll]);

  const scheduleCheck = useCallback(
    (delayMs: number) => {
      clearTimer();
      if (!activeRef.current) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void runCheckNow();
      }, delayMs);
    },
    [clearTimer, runCheckNow],
  );

  // Load settings and subscribe to live updates across windows/panels.
  useEffect(() => {
    let alive = true;
    const reloadConfig = () => {
      void tauriApi
        .getSettings?.()
        ?.then((s) => {
          if (!alive) return;
          setConfig(writingConfigFromSettings(s));
          setConfigVersion((v) => v + 1);
        })
        .catch(() => undefined);
    };

    reloadConfig();
    window.addEventListener(WRITING_CONFIG_EVENT, reloadConfig);

    let unlisten: (() => void) | null = null;
    if (isTauri()) {
      void import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen("writing-config-changed", () => {
            reloadConfig();
          }),
        )
        .then((fn) => {
          if (alive) unlisten = fn;
          else fn();
        })
        .catch(() => undefined);
    }

    return () => {
      alive = false;
      window.removeEventListener(WRITING_CONFIG_EVENT, reloadConfig);
      unlisten?.();
    };
  }, []);

  // React to enable/disable, dialect, note switch, or external reload (`syncVersion`).
  useEffect(() => {
    if (!active) {
      clearAll();
      return;
    }
    setMenu(null);
    scheduleCheck(RENDER_SETTLE_MS);
    return clearTimer;
  }, [active, config.dialect, config.grammar, config.spelling, configVersion, noteId, syncVersion, clearAll, clearTimer, scheduleCheck]);

  // Keep underlines aligned on resize/zoom changes while active.
  useEffect(() => {
    const body = bodyRef.current;
    if (!active || !body || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => recomputeRects());
    ro.observe(body);
    return () => ro.disconnect();
  }, [active, bodyRef, noteId, syncVersion, recomputeRects]);

  useEffect(() => {
    return () => {
      clearTimer();
      clearRaf();
    };
  }, [clearRaf, clearTimer]);

  const onBodyEdited = useCallback(() => {
    if (!activeRef.current) return;
    setMenu(null);
    recomputeRects();
    scheduleCheck(EDIT_DEBOUNCE_MS);
  }, [recomputeRects, scheduleCheck]);

  const onBodyRendered = useCallback(() => {
    if (!activeRef.current) {
      clearAll();
      return;
    }
    resolvedRef.current = [];
    setUnderlines((prev) => (prev.length === 0 ? prev : []));
    setMenu(null);
    scheduleCheck(RENDER_SETTLE_MS);
  }, [clearAll, scheduleCheck]);

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenuAtPoint = useCallback((clientX: number, clientY: number): boolean => {
    if (!activeRef.current) return false;
    const hit = hitTestResolvedLints(resolvedRef.current, clientX, clientY);
    if (!hit) return false;
    setMenu({
      x: clientX,
      y: clientY,
      lint: hit,
      selectedWord: hit.lint.kind === "spelling" ? hit.lint.text : undefined,
    });
    return true;
  }, []);

  const openMenuAtCaret = useCallback((): boolean => {
    if (!activeRef.current) return false;
    const body = bodyRef.current;
    if (!body) return false;
    const hit = findLintAtSelection(resolvedRef.current, body);
    if (!hit || (!hit.match && !hit.selectedWord)) return false;
    setMenu({
      x: Math.max(8, hit.rect.left),
      y: Math.max(8, hit.rect.bottom + 6),
      lint: hit.match,
      selectedWord: hit.selectedWord,
    });
    return true;
  }, [bodyRef]);

  const applySuggestion = useCallback(
    (replacement: string) => {
      const target = menu?.lint;
      const body = bodyRef.current;
      setMenu(null);
      if (!target || !body || !isResolvedLintStillValid(target)) return;
      if (applyLintReplacement(target.range, replacement, body)) {
        resolvedRef.current = resolvedRef.current.filter((item) => item !== target);
        onMutatedRef.current();
      }
    },
    [bodyRef, menu],
  );

  const addWordToVocabulary = useCallback(
    async (rawWord: string) => {
      const word = rawWord.trim();
      setMenu(null);
      if (!word) return;
      const lower = word.toLowerCase();
      resolvedRef.current = resolvedRef.current.filter(
        (item) => !(item.lint.kind === "spelling" && item.lint.text.trim().toLowerCase() === lower),
      );
      recomputeRects();
      try {
        await tauriApi.addVocabularyWords?.([word]);
      } catch {
        /* ignore IPC failure in preview */
      }
      void runCheckNow();
    },
    [recomputeRects, runCheckNow],
  );

  const ignoreInNote = useCallback(
    (item: ResolvedLint) => {
      const currentId = noteIdRef.current;
      setMenu(null);
      if (!currentId) return;
      ignoredRef.current.add(`${currentId}:${item.lint.kind}:${item.lint.text.toLowerCase()}`);
      resolvedRef.current = resolvedRef.current.filter((entry) => entry !== item);
      recomputeRects();
    },
    [recomputeRects],
  );

  return {
    active,
    underlines,
    menu,
    closeMenu,
    openMenuAtPoint,
    openMenuAtCaret,
    applySuggestion,
    addWordToVocabulary,
    ignoreInNote,
    onBodyEdited,
    onBodyRendered,
  };
}
