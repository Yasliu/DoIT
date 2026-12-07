import { useEffect, useLayoutEffect, useRef } from "react";

export const FLIP_DURATION_MS = 260;
export const FLIP_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

type FlipMode = "closed" | "open" | "closing" | "disabled";

interface StageRectSnapshot {
  relLeft: number;
  mainWidth: number;
}

/**
 * Computes the horizontal FLIP compensation when a centered stage (`maxStageWidth`)
 * shifts from a closed canvas (`closedMainWidth`) into a narrower open canvas
 * (`closedMainWidth - drawerWidth`), clamping positive shift to avoid clipping at `<main>`.
 */
export function computeOpenShiftX(
  closedMainWidth: number,
  maxStageWidth: number,
  drawerWidth: number,
  edgeGracePx = 16,
): number {
  if (closedMainWidth <= 0 || drawerWidth <= 0) return 0;
  const closedLeft = Math.max(0, (closedMainWidth - maxStageWidth) / 2);
  const openMainWidth = Math.max(0, closedMainWidth - drawerWidth);
  const openLeft = Math.max(0, (openMainWidth - maxStageWidth) / 2);
  const rawDelta = Math.max(0, closedLeft - openLeft);
  if (rawDelta <= 0.5) return 0;
  const openStageWidth = Math.min(openMainWidth, maxStageWidth);
  const rightGap = Math.max(0, openMainWidth - openLeft - openStageWidth);
  return Math.min(rawDelta, rightGap + edgeGracePx);
}

/**
 * Computes the exact FLIP transform delta between two measured stage positions:
 * - On open (`isClosing = false`), shifts right within `<main>`'s available margin + grace.
 * - On close (`isClosing = true`), shifts left from closed center back to open left (unclamped,
 *   because `openRelLeft <= closedRelLeft` and `openRelLeft + stageWidth <= fullMainWidth`).
 */
export function computeStageFlipX(params: {
  prevRelLeft: number;
  currRelLeft: number;
  availableRightGap: number;
  isClosing: boolean;
  edgeGracePx?: number;
}): number {
  const { prevRelLeft, currRelLeft, availableRightGap, isClosing, edgeGracePx = 16 } = params;
  const raw = prevRelLeft - currRelLeft;
  if (isClosing) {
    return raw < -0.5 ? raw : 0;
  }
  if (raw <= 0.5) return 0;
  return Math.min(raw, Math.max(0, availableRightGap) + edgeGracePx);
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clearStageStyle(stageEl: HTMLElement | null) {
  if (!stageEl) return;
  stageEl.style.transition = "";
  stageEl.style.transform = "";
  stageEl.style.willChange = "";
}

function measureStage(mainEl: HTMLElement): {
  stageEl: HTMLElement;
  relLeft: number;
  rightGap: number;
  mainWidth: number;
} | null {
  const stageEl = mainEl.querySelector<HTMLElement>('[data-slot="canvas-stage"]');
  if (!stageEl) return null;
  const mainRect = mainEl.getBoundingClientRect();
  const stageRect = stageEl.getBoundingClientRect();
  return {
    stageEl,
    relLeft: stageRect.left - mainRect.left,
    rightGap: mainRect.right - stageRect.right,
    mainWidth: mainRect.width,
  };
}

export interface UseCanvasFlipOptions {
  mainRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  closing: boolean;
  disabled?: boolean;
  layoutKey?: string;
}

/**
 * Coordinates 1:1 GPU-composited FLIP glides on `[data-slot="canvas-stage"]` whenever the
 * editor drawer opens or closes, eliminating per-frame `<aside>` width layout storms.
 */
export function useCanvasFlip({
  mainRef,
  open,
  closing,
  disabled = false,
  layoutKey,
}: UseCanvasFlipOptions): void {
  const mode: FlipMode = disabled ? "disabled" : closing ? "closing" : open ? "open" : "closed";
  const prevModeRef = useRef<FlipMode>(mode);
  const lastRectRef = useRef<StageRectSnapshot | null>(null);
  const activeStageRef = useRef<HTMLElement | null>(null);
  const animRef = useRef<{ raf: number; timer: number }>({ raf: 0, timer: 0 });

  const cancelAnimation = (resetStyle: boolean) => {
    if (animRef.current.raf) {
      cancelAnimationFrame(animRef.current.raf);
      animRef.current.raf = 0;
    }
    if (animRef.current.timer) {
      window.clearTimeout(animRef.current.timer);
      animRef.current.timer = 0;
    }
    if (resetStyle) {
      clearStageStyle(activeStageRef.current);
    }
  };

  useEffect(() => {
    const onResize = () => {
      if (animRef.current.timer !== 0) return;
      const mainEl = mainRef.current;
      if (!mainEl) return;
      const m = measureStage(mainEl);
      if (m) lastRectRef.current = { relLeft: m.relLeft, mainWidth: m.mainWidth };
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      cancelAnimation(true);
    };
  }, [mainRef]);

  useLayoutEffect(() => {
    const mainEl = mainRef.current;
    const prevMode = prevModeRef.current;
    prevModeRef.current = mode;

    if (!mainEl || mode === "disabled") {
      cancelAnimation(true);
      lastRectRef.current = null;
      return;
    }

    let visualPrevLeft: number | null = null;
    if (animRef.current.timer !== 0 || animRef.current.raf !== 0) {
      const stageBeforeCancel = mainEl.querySelector<HTMLElement>('[data-slot="canvas-stage"]');
      if (stageBeforeCancel && activeStageRef.current === stageBeforeCancel) {
        visualPrevLeft = stageBeforeCancel.getBoundingClientRect().left - mainEl.getBoundingClientRect().left;
      }
      cancelAnimation(true);
    }

    const measured = measureStage(mainEl);
    if (!measured) {
      cancelAnimation(true);
      lastRectRef.current = null;
      return;
    }

    const { stageEl, relLeft, rightGap, mainWidth } = measured;
    const prevSnap = lastRectRef.current;
    const switchedStage = activeStageRef.current !== null && activeStageRef.current !== stageEl;
    if (switchedStage) clearStageStyle(activeStageRef.current);

    const isOpening = (prevMode === "closed" || prevMode === "closing") && mode === "open";
    const isClosing = prevMode === "open" && mode === "closing";
    const basePrevLeft = visualPrevLeft ?? prevSnap?.relLeft ?? null;

    if ((!isOpening && !isClosing) || basePrevLeft === null || prefersReducedMotion()) {
      if (mode === "closed") cancelAnimation(true);
      lastRectRef.current = { relLeft, mainWidth };
      activeStageRef.current = stageEl;
      return;
    }

    const shiftX = computeStageFlipX({
      prevRelLeft: basePrevLeft,
      currRelLeft: relLeft,
      availableRightGap: rightGap,
      isClosing,
    });

    lastRectRef.current = { relLeft, mainWidth };

    if (Math.abs(shiftX) < 0.5) {
      cancelAnimation(true);
      activeStageRef.current = stageEl;
      return;
    }

    cancelAnimation(false);
    activeStageRef.current = stageEl;
    stageEl.style.transition = "none";
    stageEl.style.willChange = "transform";
    stageEl.style.transform = `translate3d(${shiftX}px, 0, 0)`;
    void stageEl.offsetWidth;

    animRef.current.raf = requestAnimationFrame(() => {
      animRef.current.raf = 0;
      if (activeStageRef.current !== stageEl) return;
      stageEl.style.transition = `transform ${FLIP_DURATION_MS}ms ${FLIP_EASING}`;
      stageEl.style.transform = "translate3d(0, 0, 0)";
    });

    animRef.current.timer = window.setTimeout(() => {
      animRef.current.timer = 0;
      if (activeStageRef.current === stageEl) clearStageStyle(stageEl);
    }, FLIP_DURATION_MS + 25);
  }, [mainRef, mode, layoutKey]);
}
