import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize, Pause, Play, StepBack, StepForward } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../store";
import { inTauri } from "../lib/backend";
import { PreviewEngine } from "../lib/engine";
import { clipMatrix, clipSize, hitTest, trAt } from "../lib/render";
import { clipEnd, projectDuration } from "../lib/project";
import { layoutText } from "../lib/text";
import { timecode } from "../lib/time";
import type { AspectPreset, PreviewZoom, Transform } from "../types";

interface DragState {
  /** axis-*: stretch media; box-*: resize a text clip's box (re-wraps, never distorts glyphs) */
  mode: "move" | "scale" | "axis-x" | "axis-y" | "box-x" | "box-y";
  /** grabbed handle, as fractions of the box */
  fx: number;
  fy: number;
  /** box size (unscaled px) at drag start */
  w0: number;
  h0: number;
  /** text clips: padding/stroke/shadow margin around the text area */
  margin: number;
  /**
   * The point that stays put while resizing: the opposite edge/corner, or the anchor with Alt.
   * Recomputed when Alt is pressed or released mid-drag (pivotKey tracks which one is active).
   */
  pivotKey: string;
  pfx: number;
  pfy: number;
  pivot: { x: number; y: number };
  id: string;
  sx: number;
  sy: number;
  tr0: Transform;
  box0: { minX: number; maxX: number; minY: number; maxY: number };
}

/** Selection handles, as fractions of the clip box. Corners scale uniformly, edges stretch one axis. */
const HANDLES = [
  { id: "nw", fx: 0, fy: 0, kind: "corner" },
  { id: "n", fx: 0.5, fy: 0, kind: "y" },
  { id: "ne", fx: 1, fy: 0, kind: "corner" },
  { id: "e", fx: 1, fy: 0.5, kind: "x" },
  { id: "se", fx: 1, fy: 1, kind: "corner" },
  { id: "s", fx: 0.5, fy: 1, kind: "y" },
  { id: "sw", fx: 0, fy: 1, kind: "corner" },
  { id: "w", fx: 0, fy: 0.5, kind: "x" },
] as const;

export default function Player() {
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.playhead);
  const playing = useStore((s) => s.playing);
  const selectedId = useStore((s) => s.selectedClipId);
  const previewZoom = useStore((s) => s.previewZoom);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [avail, setAvail] = useState({ w: 640, h: 360 });
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const drag = useRef<DragState | null>(null);

  useEffect(() => {
    const engine = new PreviewEngine(canvasRef.current!);
    engine.start();
    return () => engine.stop();
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => setAvail({ w: el.clientWidth - 24, h: el.clientHeight - 24 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ds =
    previewZoom === "fit"
      ? Math.max(0.05, Math.min(avail.w / project.width, avail.h / project.height))
      : previewZoom;

  const sel = project.clips.find((c) => c.id === selectedId);
  const selVisible =
    sel &&
    sel.type !== "audio" &&
    playhead >= sel.start &&
    playhead < clipEnd(sel) &&
    !project.tracks.find((t) => t.id === sel.trackId)?.hidden;

  const box = useMemo(() => {
    if (!sel || !selVisible) return null;
    const { w, h } = clipSize(project, sel);
    const m = clipMatrix(project, sel, playhead);
    const at = (fx: number, fy: number) => m.transformPoint(new DOMPoint(fx * w, fy * h));
    return {
      corners: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)],
      handles: HANDLES.map((hd) => ({ ...hd, pt: at(hd.fx, hd.fy) })),
    };
  }, [project, sel, selVisible, playhead]);

  const toCanvas = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: (e.clientX - r.left) / ds, y: (e.clientY - r.top) / ds };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    const p = s.project;
    const pt = toCanvas(e);
    const handle = (e.target as HTMLElement).dataset.handle;
    const clip = handle && sel ? sel : hitTest(p, s.playhead, pt.x, pt.y);
    if (!clip) {
      s.select(null);
      return;
    }
    s.select(clip.id);
    if (p.tracks.find((t) => t.id === clip.trackId)?.locked) return;
    const { w, h } = clipSize(p, clip);
    const m = clipMatrix(p, clip, s.playhead);
    const pts = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ].map(([x, y]) => m.transformPoint(new DOMPoint(x, y)));
    const hd = HANDLES.find((x) => x.id === handle);
    const tr = trAt(clip, s.playhead);
    let mode: DragState["mode"] = "move";
    if (hd?.kind === "corner") mode = "scale";
    else if (hd?.kind === "x") mode = clip.type === "text" ? "box-x" : "axis-x";
    else if (hd?.kind === "y") mode = clip.type === "text" ? "box-y" : "axis-y";
    drag.current = {
      mode,
      fx: hd?.fx ?? 0,
      fy: hd?.fy ?? 0,
      w0: w,
      h0: h,
      margin: clip.type === "text" && clip.text ? layoutText(clip.text).margin : 0,
      pivotKey: "",
      pfx: 0,
      pfy: 0,
      pivot: { x: 0, y: 0 },
      id: clip.id,
      sx: pt.x,
      sy: pt.y,
      tr0: { ...tr },
      box0: {
        minX: Math.min(...pts.map((q) => q.x)),
        maxX: Math.max(...pts.map((q) => q.x)),
        minY: Math.min(...pts.map((q) => q.y)),
        maxY: Math.max(...pts.map((q) => q.y)),
      },
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = useStore.getState().project;
    const pt = toCanvas(e);
    const update = useStore.getState().updateTransform;
    if (d.mode === "move") {
      let dx = pt.x - d.sx;
      let dy = pt.y - d.sy;
      const thr = 8 / ds;
      const g: { x?: number; y?: number } = {};
      // hold Ctrl to ignore the snap guides
      if (!e.ctrlKey) {
        const cxBox = (d.box0.minX + d.box0.maxX) / 2;
        const cyBox = (d.box0.minY + d.box0.maxY) / 2;
        const xs: [number, number][] = [
          [cxBox + dx, p.width / 2],
          [d.box0.minX + dx, 0],
          [d.box0.maxX + dx, p.width],
        ];
        const ys: [number, number][] = [
          [cyBox + dy, p.height / 2],
          [d.box0.minY + dy, 0],
          [d.box0.maxY + dy, p.height],
        ];
        const bx = xs.map(([v, target]) => ({ diff: target - v, target })).sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff))[0];
        const by = ys.map(([v, target]) => ({ diff: target - v, target })).sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff))[0];
        if (Math.abs(bx.diff) < thr) {
          dx += bx.diff;
          g.x = bx.target;
        }
        if (Math.abs(by.diff) < thr) {
          dy += by.diff;
          g.y = by.target;
        }
      }
      setGuides(g);
      update(d.id, { x: Math.round(d.tr0.x + dx), y: Math.round(d.tr0.y + dy) }, `move-${d.id}`);
      return;
    }

    // ---- resizing ----
    const st = useStore.getState();
    const key = `resize-${d.id}`;
    const clip0 = p.clips.find((c) => c.id === d.id);
    if (!clip0) return;
    const now = useStore.getState().playhead;
    const tr = trAt(clip0, now);

    // pivot: the opposite side stays fixed; with Alt the clip grows/shrinks around its anchor (centre)
    const centred = e.altKey;
    const pivotKey = centred ? "anchor" : "opposite";
    if (d.pivotKey !== pivotKey) {
      d.pivotKey = pivotKey;
      if (centred) {
        d.pfx = tr.anchorX;
        d.pfy = tr.anchorY;
      } else {
        d.pfx = d.mode === "axis-y" || d.mode === "box-y" ? tr.anchorX : 1 - d.fx;
        d.pfy = d.mode === "axis-x" || d.mode === "box-x" ? tr.anchorY : 1 - d.fy;
      }
      const { w, h } = clipSize(p, clip0);
      const q = clipMatrix(p, clip0, now).transformPoint(new DOMPoint(d.pfx * w, d.pfy * h));
      d.pivot = { x: q.x, y: q.y };
      // restart the gesture from the current state so switching pivots doesn't jump
      d.sx = pt.x;
      d.sy = pt.y;
      d.tr0 = { ...tr };
      d.w0 = w;
      d.h0 = h;
    }

    const round = (v: number) => Math.round(Math.min(20, Math.max(0.02, v)) * 1000) / 1000;
    const th = (d.tr0.rotation * Math.PI) / 180;
    const vx = pt.x - d.pivot.x;
    const vy = pt.y - d.pivot.y;
    const alongX = vx * Math.cos(th) + vy * Math.sin(th);
    const alongY = -vx * Math.sin(th) + vy * Math.cos(th);

    if (d.mode === "scale") {
      const d0 = Math.hypot(d.sx - d.pivot.x, d.sy - d.pivot.y) || 1;
      st.updateTransform(d.id, { scale: round((d.tr0.scale * Math.hypot(vx, vy)) / d0) }, key);
    } else if (d.mode === "axis-x" || d.mode === "axis-y") {
      const horizontal = d.mode === "axis-x";
      const span = horizontal ? (d.fx - d.pfx) * d.w0 : (d.fy - d.pfy) * d.h0;
      if (Math.abs(span) < 1e-6) return;
      const eff = (horizontal ? alongX : alongY) / span;
      st.updateTransform(d.id, horizontal ? { scaleX: round(eff / d.tr0.scale) } : { scaleY: round(eff / d.tr0.scale) }, key);
    } else {
      const horizontal = d.mode === "box-x";
      const frac = horizontal ? d.fx - d.pfx : d.fy - d.pfy;
      if (Math.abs(frac) < 1e-6) return;
      const k = d.tr0.scale * ((horizontal ? d.tr0.scaleX : d.tr0.scaleY) ?? 1);
      const fontSize = clip0.text?.fontSize ?? 40;
      // full box size that puts the grabbed edge under the pointer, minus margins = text area
      const full = (horizontal ? alongX : alongY) / (frac * k);
      const area = Math.round(Math.max(fontSize * (horizontal ? 1 : 1.25), full - d.margin * 2));
      st.updateText(d.id, horizontal ? { boxWidth: area } : { boxHeight: area }, key);
    }

    // move the clip so the pivot point lands back where it was
    const s2 = useStore.getState();
    const clip1 = s2.project.clips.find((c) => c.id === d.id);
    if (!clip1) return;
    const { w: w1, h: h1 } = clipSize(s2.project, clip1);
    const q1 = clipMatrix(s2.project, clip1, now).transformPoint(new DOMPoint(d.pfx * w1, d.pfy * h1));
    const ddx = d.pivot.x - q1.x;
    const ddy = d.pivot.y - q1.y;
    if (Math.abs(ddx) > 0.01 || Math.abs(ddy) > 0.01) {
      const cur = trAt(clip1, now);
      s2.updateTransform(d.id, { x: cur.x + ddx, y: cur.y + ddy }, key);
    }
  };

  const onPointerUp = () => {
    drag.current = null;
    setGuides({});
  };

  const W = project.width * ds;
  const H = project.height * ds;

  return (
    <div className="pane player" data-player>
      <div className="stage-wrap" ref={wrapRef}>
        <div className="stage" style={{ width: W, height: H }}>
          <canvas ref={canvasRef} style={{ width: W, height: H }} />
          <div
            className="stage-overlay"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <svg width={W} height={H}>
              {guides.x != null && <line className="guide" x1={guides.x * ds} x2={guides.x * ds} y1={0} y2={H} />}
              {guides.y != null && <line className="guide" y1={guides.y * ds} y2={guides.y * ds} x1={0} x2={W} />}
              {box && (
                <polygon className="sel-box" points={box.corners.map((q) => `${q.x * ds},${q.y * ds}`).join(" ")} />
              )}
            </svg>
            {box?.handles.map((hd) => (
              <div
                key={hd.id}
                className={`handle ${hd.kind}`}
                data-handle={hd.id}
                style={{ left: hd.pt.x * ds, top: hd.pt.y * ds }}
              />
            ))}
          </div>
        </div>
      </div>
      <PlayerControls playing={playing} />
    </div>
  );
}

/** Fullscreens the player card; falls back to the native window if element fullscreen is unavailable. */
export async function toggleFullscreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen().catch(() => {});
    return;
  }
  const el = document.querySelector<HTMLElement>("[data-player]");
  try {
    await el!.requestFullscreen();
  } catch {
    if (!inTauri) return;
    const win = getCurrentWindow();
    win.setFullscreen(!(await win.isFullscreen()));
  }
}

function PlayerControls({ playing }: { playing: boolean }) {
  const playhead = useStore((s) => s.playhead);
  const project = useStore((s) => s.project);
  const togglePlay = useStore((s) => s.togglePlay);
  const stepFrames = useStore((s) => s.stepFrames);
  const setAspect = useStore((s) => s.setAspect);
  const previewZoom = useStore((s) => s.previewZoom);
  const setPreviewZoom = useStore((s) => s.setPreviewZoom);
  const total = projectDuration(project);

  return (
    <div className="player-controls">
      <div className="tc">
        <span className="now">{timecode(playhead, project.fps)}</span>
        <span className="muted"> / {timecode(total, project.fps)}</span>
      </div>
      <div className="transport">
        <button className="ibtn" onClick={() => stepFrames(-1)} data-tip="이전 프레임  ←" data-tip-pos="top">
          <StepBack size={16} strokeWidth={1.8} />
        </button>
        <button className="ibtn play" onClick={togglePlay} data-tip="재생 / 일시정지  Space" data-tip-pos="top">
          {playing ? <Pause size={20} fill="currentColor" strokeWidth={0} /> : <Play size={20} fill="currentColor" strokeWidth={0} />}
        </button>
        <button className="ibtn" onClick={() => stepFrames(1)} data-tip="다음 프레임  →" data-tip-pos="top">
          <StepForward size={16} strokeWidth={1.8} />
        </button>
      </div>
      <div className="view-opts">
        <select className="thin" value={project.aspect} onChange={(e) => setAspect(e.target.value as AspectPreset)} aria-label="화면 비율">
          <option value="16:9">16:9</option>
          <option value="9:16">9:16</option>
          <option value="1:1">1:1</option>
        </select>
        <select
          className="thin"
          value={String(previewZoom)}
          onChange={(e) => setPreviewZoom((e.target.value === "fit" ? "fit" : Number(e.target.value)) as PreviewZoom)}
          aria-label="미리보기 배율"
        >
          <option value="fit">맞춤</option>
          <option value="0.5">50%</option>
          <option value="1">100%</option>
        </select>
        <button className="ibtn" onClick={toggleFullscreen} data-tip="전체 화면" data-tip-pos="top-end">
          <Maximize size={15} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  );
}
