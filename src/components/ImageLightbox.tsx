import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckIcon as Check,
  CopyIcon as Copy,
  ArrowSquareOutIcon as ExternalLink,
  XIcon as X,
} from "@phosphor-icons/react";
import { copyImageToClipboard, openExternalUrl } from "../lib/format";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 8;

interface ImageLightboxProps {
  src: string;
  onClose: () => void;
}

/**
 * High-fidelity image viewer with native-resolution rasterization.
 * Dynamically sizes the img element to eliminate low-res GPU layer caching,
 * ensuring razor-sharp clarity in compact companion windows and full screens.
 */
export function ImageLightbox({ src, onClose }: ImageLightboxProps) {
  const viewRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const s = useRef({
    zoom: 1,
    x: 0,
    y: 0,
    dragging: false,
    moved: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    raf: 0,
    natW: 0,
    natH: 0,
    fitScale: 1,
  });
  /** The size and offset last painted, where an animated zoom starts from. */
  const shown = useRef({ w: 0, x: 0, y: 0 });
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyImageToClipboard(src);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const updateSize = useCallback(() => {
    const img = imgRef.current;
    const view = viewRef.current;
    if (!img || !view) return;
    const st = s.current;
    if (!st.natW || !st.natH) {
      st.natW = img.naturalWidth || 800;
      st.natH = img.naturalHeight || 600;
    }
    const viewW = view.clientWidth || window.innerWidth;
    const viewH = view.clientHeight || window.innerHeight;
    const availW = Math.max(120, viewW - 24);
    const availH = Math.max(120, viewH - 40);

    st.fitScale = Math.min(availW / st.natW, availH / st.natH, 1);
  }, []);

  const paint = useCallback((animate: boolean) => {
    const img = imgRef.current;
    if (!img) return;
    const st = s.current;

    const baseW = (st.natW || 800) * (st.fitScale || 1);
    const baseH = (st.natH || 600) * (st.fitScale || 1);
    const targetW = Math.round(baseW * st.zoom);
    const targetH = Math.round(baseH * st.zoom);

    const prev = shown.current;
    img.style.width = `${targetW}px`;
    img.style.height = `${targetH}px`;
    img.style.maxWidth = "none";
    img.style.maxHeight = "none";
    if (animate && prev.w > 0 && prev.w !== targetW) {
      // The size snaps and a transform carries the image from where it was, so only transform
      // animates: animating width and height re-laid out the image on every frame.
      img.style.transition = "none";
      img.style.transform = `translate3d(${prev.x}px, ${prev.y}px, 0) scale(${prev.w / targetW})`;
      void img.offsetWidth;
    }
    img.style.transition = animate ? "transform 140ms cubic-bezier(0.23, 1, 0.32, 1)" : "none";
    img.style.transform = `translate3d(${st.x}px, ${st.y}px, 0)`;
    shown.current = { w: targetW, x: st.x, y: st.y };

    if (labelRef.current) {
      const isNative = Math.abs(st.zoom * st.fitScale - 1) < 0.05;
      labelRef.current.textContent = isNative ? "1:1" : `${Math.round(st.zoom * 100)}%`;
    }
  }, []);

  const schedulePaint = useCallback(() => {
    const st = s.current;
    if (st.raf) return;
    st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      paint(false);
    });
  }, [paint]);

  // Zoom keeping the point under (cx, cy) fixed
  const zoomAt = useCallback(
    (factor: number, cx: number | null, cy: number | null, animate: boolean) => {
      const st = s.current;
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, st.zoom * factor));
      if (next === st.zoom) return;
      const view = viewRef.current;
      if (view && cx !== null && cy !== null) {
        const r = view.getBoundingClientRect();
        const dx = cx - (r.left + r.width / 2);
        const dy = cy - (r.top + r.height / 2);
        const ratio = next / st.zoom;
        st.x = dx - (dx - st.x) * ratio;
        st.y = dy - (dy - st.y) * ratio;
      }
      st.zoom = next;
      if (next <= 1) {
        st.x = 0;
        st.y = 0;
      }
      if (animate) paint(true);
      else schedulePaint();
    },
    [paint, schedulePaint],
  );

  const reset = useCallback(() => {
    const st = s.current;
    st.zoom = 1;
    st.x = 0;
    st.y = 0;
    paint(true);
  }, [paint]);

  const toggleNative = useCallback(() => {
    const st = s.current;
    if (st.fitScale && st.fitScale < 1) {
      const nativeZoom = 1 / st.fitScale;
      if (Math.abs(st.zoom - nativeZoom) < 0.1) {
        reset();
      } else {
        st.zoom = nativeZoom;
        st.x = 0;
        st.y = 0;
        paint(true);
      }
    } else {
      if (st.zoom === 1) zoomAt(2, null, null, true);
      else reset();
    }
  }, [paint, reset, zoomAt]);

  const handleImgLoad = () => {
    const img = imgRef.current;
    if (!img) return;
    s.current.natW = img.naturalWidth;
    s.current.natH = img.naturalHeight;
    updateSize();
    paint(false);
  };

  useEffect(() => {
    updateSize();
    paint(false);
  }, [updateSize, paint]);

  // Non-passive wheel listener (React's onWheel is passive and cannot prevent page scroll)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY, false);
    };
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Escape closes only the viewer; Ctrl + / - / 0 and touchpad pinch zoom the image
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd" || e.code === "Equal") {
          e.preventDefault();
          e.stopPropagation();
          zoomAt(1.25, null, null, true);
          return;
        }
        if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract" || e.code === "Minus") {
          e.preventDefault();
          e.stopPropagation();
          zoomAt(1 / 1.25, null, null, true);
          return;
        }
        if (e.key === "0" || e.code === "Numpad0" || e.code === "Digit0") {
          e.preventDefault();
          e.stopPropagation();
          reset();
        }
      }
    };
    const onPinch = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      if (typeof detail === "number" && detail !== 0) {
        zoomAt(detail > 0 ? 1.15 : 1 / 1.15, null, null, false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("doit:pinch-zoom", onPinch);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("doit:pinch-zoom", onPinch);
    };
  }, [onClose, reset, zoomAt]);

  useEffect(() => () => cancelAnimationFrame(s.current.raf), []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const st = s.current;
    st.dragging = true;
    st.moved = false;
    st.sx = e.clientX;
    st.sy = e.clientY;
    st.px = st.x;
    st.py = st.y;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = s.current;
    if (!st.dragging) return;
    const dx = e.clientX - st.sx;
    const dy = e.clientY - st.sy;
    if (!st.moved && Math.hypot(dx, dy) > 3) st.moved = true;
    if (!st.moved) return;
    st.x = st.px + dx;
    st.y = st.py + dy;
    schedulePaint();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = s.current;
    if (!st.dragging) return;
    st.dragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (st.moved) return;
    const r = imgRef.current?.getBoundingClientRect();
    const onImage = !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!onImage) {
      onClose();
      return;
    }
    if (st.zoom === 1) zoomAt(2, e.clientX, e.clientY, true);
    else reset();
  };

  const btn =
    "grid size-6 place-items-center rounded text-[14px] font-bold text-white/70 transition-colors hover:bg-white/10 hover:text-white cursor-pointer";

  return createPortal(
    <div
      className="fixed inset-0 z-[99999] flex select-none flex-col items-center justify-center bg-black/92 p-2"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="z-20 mb-2 flex items-center gap-1.5 rounded-full border border-white/20 bg-black/85 px-3 py-1.5 shadow-xl backdrop-blur-md"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button type="button" className={btn} title="Zoom out" onClick={() => zoomAt(1 / 1.25, null, null, true)}>
          -
        </button>
        <span ref={labelRef} className="min-w-[42px] text-center font-mono text-[10px] font-semibold text-white/90">
          100%
        </span>
        <button type="button" className={btn} title="Zoom in" onClick={() => zoomAt(1.25, null, null, true)}>
          +
        </button>
        <button
          type="button"
          onClick={toggleNative}
          title="Toggle 1:1 original pixel resolution / Fit"
          className="ml-0.5 cursor-pointer rounded bg-white/10 px-2 py-0.5 font-mono text-[9.5px] uppercase text-white/90 hover:bg-white/20 transition-colors"
        >
          1:1
        </button>
        <button
          type="button"
          onClick={handleCopy}
          title="Copy full-resolution image to clipboard"
          className="flex items-center gap-1 cursor-pointer rounded bg-white/10 px-2 py-0.5 font-mono text-[9.5px] uppercase text-white/90 hover:bg-white/20 transition-colors"
        >
          {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        <button
          type="button"
          onClick={() => openExternalUrl(src)}
          title="Open in external system viewer"
          className="grid size-6 place-items-center rounded text-white/70 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
        >
          <ExternalLink size={11.5} />
        </button>
        <span className="mx-0.5 h-3 w-px bg-white/20" />
        <button type="button" className={btn} title="Close preview" onClick={onClose}>
          <X size={13} weight="bold" />
        </button>
      </div>

      <div
        ref={viewRef}
        className="relative flex w-full flex-1 cursor-grab items-center justify-center overflow-hidden p-2 active:cursor-grabbing"
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          ref={imgRef}
          src={src}
          alt="Preview"
          draggable={false}
          onLoad={handleImgLoad}
          className="rounded-xl border border-white/20 object-contain shadow-2xl"
          style={{
            imageRendering: "-webkit-optimize-contrast",
            transformOrigin: "center center",
          }}
          title="Drag to pan | click to toggle 2x | scroll to zoom"
        />
      </div>
    </div>,
    document.body,
  );
}
