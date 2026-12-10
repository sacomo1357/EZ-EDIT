import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize, Pause, Play, StepBack, StepForward } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../store";
import { inTauri } from "../lib/backend";
import { setProxyMode } from "../lib/actions";
import { PreviewEngine } from "../lib/engine";
import { clipMatrix, clipSize, hitTest, trAt } from "../lib/render";
import { clipEnd, projectDuration } from "../lib/project";
import { layoutText } from "../lib/text";
import { timecode } from "../lib/time";
import type { AspectPreset, Clip, ClipMask, PreviewZoom, Project, Transform } from "../types";
import { DEFAULT_CHROMA, clipBox, fxState, maskAt } from "../lib/effects";
import { METER_MAX_DB, METER_MIN_DB, meterPos, readLevels } from "../lib/meter";
import { _t } from "../lib/i18n";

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

interface MaskDrag {
  id: string;
  handle: string;
  /** the mask when the drag started (keyframes applied) */
  m0: ClipMask;
  /** canvas → mask frame (origin at the mask centre, axes along the mask), at drag start */
  inv: DOMMatrix;
  /** canvas → clip box coordinates, at drag start */
  clipInv: DOMMatrix;
  l0: DOMPoint;
  /** mask centre on the canvas */
  C: { x: number; y: number };
  /** pointer angle around C at drag start, degrees */
  a0: number;
  /** distance of the feather handle from the edge, in box units */
  offV: number;
}

type P2 = { x: number; y: number };

/**
 * Geometry of the on-canvas mask editor, in project canvas px: the outline of the shape (and of its feather),
 * and the handles. Everything is laid out in the mask's own frame (centre, rotated) and mapped through the
 * clip matrix, so it follows the clip's position / scale / rotation. Mirrors drawMask() in effects.ts.
 */
function buildMaskOverlay(p: Project, c: Clip, t: number, ds: number) {
  const m = maskAt(c, t - c.start)!;
  const { w, h } = clipBox(p, c);
  const M = clipMatrix(p, c, t)
    .translate(w / 2 + m.x, h / 2 + m.y)
    .rotate(m.rotation);
  const at = (u: number, v: number): P2 => {
    const q = M.transformPoint(new DOMPoint(u, v));
    return { x: q.x, y: q.y };
  };
  // canvas px per box unit along the mask's axes, to keep handle offsets constant on screen
  const sv = Math.hypot(M.c, M.d) || 1;
  const hw = Math.max(0.5, m.w / 2);
  const hh = Math.max(0.5, m.h / 2);
  const big = Math.max(w, h) * 2;
  const feather = Math.max(0, m.feather);
  const offV = 14 / ds / sv;

  const shapeLines = (extra: number): P2[][] => {
    if (m.shape === "circle") {
      const pts: P2[] = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        pts.push(at((hw + extra) * Math.cos(a), (hh + extra) * Math.sin(a)));
      }
      return [pts];
    }
    if (m.shape === "rect") {
      const W = hw + extra;
      const H = hh + extra;
      const r = Math.min(W, H) * Math.max(0, Math.min(1, m.round));
      const pts: P2[] = [];
      // four arcs, starting at the top-right corner going clockwise
      const corners: [number, number, number][] = [
        [W - r, -H + r, -90],
        [W - r, H - r, 0],
        [-W + r, H - r, 90],
        [-W + r, -H + r, 180],
      ];
      for (const [cx, cy, a0] of corners) {
        for (let i = 0; i <= 8; i++) {
          const a = ((a0 + (i / 8) * 90) * Math.PI) / 180;
          pts.push(at(cx + r * Math.cos(a), cy + r * Math.sin(a)));
        }
      }
      pts.push(pts[0]);
      return [pts];
    }
    if (m.shape === "mirror") {
      return [-1, 1].map((s) => [at(-big, s * (hh + extra)), at(big, s * (hh + extra))]);
    }
    return [[at(-big, extra), at(big, extra)]];
  };

  const edge = m.shape === "split" ? 0 : hh;
  const rotV = -edge - 30 / ds / sv;
  const handles: { id: string; pt: P2 }[] = [{ id: "c", pt: at(0, 0) }];
  if (m.shape === "circle" || m.shape === "rect") {
    handles.push({ id: "e", pt: at(hw, 0) }, { id: "w", pt: at(-hw, 0) });
  }
  if (m.shape !== "split") handles.push({ id: "n", pt: at(0, -hh) }, { id: "s", pt: at(0, hh) });
  if (m.shape === "rect") {
    handles.push(
      { id: "ne", pt: at(hw, -hh) },
      { id: "nw", pt: at(-hw, -hh) },
      { id: "se", pt: at(hw, hh) },
      { id: "sw", pt: at(-hw, hh) },
    );
  }
  handles.push({ id: "rot", pt: at(0, rotV) }, { id: "feather", pt: at(0, edge + feather + offV) });

  return {
    m,
    M,
    offV,
    outline: shapeLines(0),
    feather: feather > 0 ? shapeLines(feather) : [],
    stem: [at(0, -edge), at(0, rotV)] as [P2, P2],
    handles,
  };
}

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
  const maskDrag = useRef<MaskDrag | null>(null);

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
    sel.type !== "adjustment" &&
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

  const maskEdit = useStore((s) => s.maskEdit);
  const maskOv = useMemo(() => {
    if (!maskEdit || !sel || !selVisible || !sel.mask) return null;
    return buildMaskOverlay(project, sel, playhead, ds);
  }, [maskEdit, project, sel, selVisible, playhead, ds]);

  /** Starts dragging one of the mask handles. */
  const startMaskDrag = (handle: string, e: React.PointerEvent) => {
    const s = useStore.getState();
    const clip = s.project.clips.find((c) => c.id === selectedId);
    if (!clip?.mask) return;
    if (s.project.tracks.find((t) => t.id === clip.trackId)?.locked) return;
    const ov = buildMaskOverlay(s.project, clip, s.playhead, ds);
    const pt = toCanvas(e);
    const C = ov.M.transformPoint(new DOMPoint(0, 0));
    const clipInv = clipMatrix(s.project, clip, s.playhead).inverse();
    maskDrag.current = {
      id: clip.id,
      handle,
      m0: ov.m,
      inv: ov.M.inverse(),
      clipInv,
      l0: clipInv.transformPoint(new DOMPoint(pt.x, pt.y)),
      C: { x: C.x, y: C.y },
      a0: (Math.atan2(pt.y - C.y, pt.x - C.x) * 180) / Math.PI,
      offV: ov.offV,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const moveMaskDrag = (e: React.PointerEvent) => {
    const md = maskDrag.current!;
    const pt = toCanvas(e);
    const upd = useStore.getState().updateMask;
    const key = `maskdrag-${md.id}`;
    const q = md.inv.transformPoint(new DOMPoint(pt.x, pt.y));
    const r1 = (v: number) => Math.round(v * 10) / 10;
    const half = (v: number) => r1(Math.max(1, 2 * Math.abs(v)));
    const h = md.handle;
    if (h === "c") {
      const l = md.clipInv.transformPoint(new DOMPoint(pt.x, pt.y));
      upd(md.id, { x: Math.round(md.m0.x + l.x - md.l0.x), y: Math.round(md.m0.y + l.y - md.l0.y) }, key);
    } else if (h === "rot") {
      let rot = md.m0.rotation + ((Math.atan2(pt.y - md.C.y, pt.x - md.C.x) * 180) / Math.PI - md.a0);
      if (e.shiftKey) rot = Math.round(rot / 15) * 15;
      upd(md.id, { rotation: r1(rot) }, key);
    } else if (h === "feather") {
      const base = md.m0.shape === "split" ? 0 : Math.max(0.5, md.m0.h / 2);
      upd(md.id, { feather: Math.round(Math.max(0, q.y - base - md.offV)) }, key);
    } else {
      const patch: { w?: number; h?: number } = {};
      if (h.includes("e") || h.includes("w")) patch.w = half(q.x);
      if (h.includes("n") || h.includes("s")) patch.h = half(q.y);
      // Shift on a corner keeps the shape's proportions
      if (e.shiftKey && patch.w != null && patch.h != null) {
        const sc = Math.max(patch.w / md.m0.w, patch.h / md.m0.h);
        patch.w = r1(Math.max(1, md.m0.w * sc));
        patch.h = r1(Math.max(1, md.m0.h * sc));
      }
      upd(md.id, patch, key);
    }
  };

  const toCanvas = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: (e.clientX - r.left) / ds, y: (e.clientY - r.top) / ds };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    const p = s.project;
    const pt = toCanvas(e);
    const maskHandle = (e.target as HTMLElement).dataset.mh;
    if (maskHandle && sel?.mask) {
      startMaskDrag(maskHandle, e);
      return;
    }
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
    if (maskDrag.current) {
      moveMaskDrag(e);
      return;
    }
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
      // full box size that puts the grabbed edge under the pointer, minus margins = text area.
      // No minimum: the text scales to whatever box results.
      const full = (horizontal ? alongX : alongY) / (frac * k);
      const area = Math.round(Math.max(1, full - d.margin * 2));
      // the side not being dragged keeps its current size, so only the text inside changes
      const t0 = clip0.text!;
      const L = layoutText(t0);
      const otherW = Math.round(t0.boxWidth ?? L.w - L.margin * 2);
      const otherH = Math.round(t0.boxHeight ?? L.h - L.margin * 2);
      st.updateText(d.id, horizontal ? { boxWidth: area, boxHeight: otherH } : { boxHeight: area, boxWidth: otherW }, key);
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
    maskDrag.current = null;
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
              {maskOv && (
                <>
                  {maskOv.feather.map((pts, i) => (
                    <polyline key={`f${i}`} className="mask-feather" points={pts.map((q) => `${q.x * ds},${q.y * ds}`).join(" ")} />
                  ))}
                  {maskOv.outline.map((pts, i) => (
                    <polyline key={`o${i}`} className="mask-line" points={pts.map((q) => `${q.x * ds},${q.y * ds}`).join(" ")} />
                  ))}
                  <line
                    className="mask-line"
                    x1={maskOv.stem[0].x * ds}
                    y1={maskOv.stem[0].y * ds}
                    x2={maskOv.stem[1].x * ds}
                    y2={maskOv.stem[1].y * ds}
                  />
                </>
              )}
            </svg>
            {maskOv?.handles.map((hd) => (
              <div
                key={hd.id}
                className={`handle mask ${hd.id.length <= 2 && hd.id !== "c" ? "edge" : hd.id}`}
                data-mh={hd.id}
                style={{ left: hd.pt.x * ds, top: hd.pt.y * ds }}
              />
            ))}
            {box?.handles.map((hd) => (
              <div
                key={hd.id}
                className={`handle ${hd.kind}`}
                data-handle={hd.id}
                style={{ left: hd.pt.x * ds, top: hd.pt.y * ds }}
              />
            ))}
          </div>
          <ColorPicker canvasRef={canvasRef} ds={ds} />
        </div>
      </div>
      <PlayerControls playing={playing} />
    </div>
  );
}

/**
 * Eyedropper for the chroma key: while `colorPick` is set, a loupe follows the pointer over the preview
 * and a click stores the colour under it as the key colour. The preview shows the unkeyed picture meanwhile.
 */
function ColorPicker({ canvasRef, ds }: { canvasRef: React.RefObject<HTMLCanvasElement>; ds: number }) {
  const target = useStore((s) => s.colorPick);
  const loupe = useRef<HTMLCanvasElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; hex: string } | null>(null);

  useEffect(() => {
    fxState.picking = !!target;
    if (!target) setAt(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStore.setState({ colorPick: null });
    };
    window.addEventListener("keydown", onKey);
    return () => {
      fxState.picking = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [target]);

  if (!target) return null;

  const RADIUS = 5; // loupe shows (2*RADIUS+1)² preview pixels
  const sample = (e: React.PointerEvent) => {
    const cv = canvasRef.current;
    if (!cv) return null;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) / ds);
    const y = Math.round((e.clientY - r.top) / ds);
    const ctx = cv.getContext("2d");
    if (!ctx || x < 0 || y < 0 || x >= cv.width || y >= cv.height) return null;
    try {
      const d = ctx.getImageData(x, y, 1, 1).data;
      const hex = "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
      const lc = loupe.current?.getContext("2d");
      if (lc) {
        lc.imageSmoothingEnabled = false;
        lc.clearRect(0, 0, 96, 96);
        lc.drawImage(cv, x - RADIUS, y - RADIUS, RADIUS * 2 + 1, RADIUS * 2 + 1, 0, 0, 96, 96);
      }
      return { x: e.clientX - r.left, y: e.clientY - r.top, hex };
    } catch {
      return null;
    }
  };

  return (
    <div
      className="pick-overlay"
      onPointerMove={(e) => setAt(sample(e))}
      onPointerLeave={() => setAt(null)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const hit = sample(e);
        if (hit) {
          const c = useStore.getState().project.clips.find((x) => x.id === target.clipId);
          if (c) useStore.getState().updateClip(c.id, { chroma: { ...DEFAULT_CHROMA, ...c.chroma, enabled: true, color: hit.hex } });
        }
        useStore.setState({ colorPick: null });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        useStore.setState({ colorPick: null });
      }}
    >
      <div className="pick-loupe" style={{ left: at?.x ?? 0, top: at?.y ?? 0, display: at ? "block" : "none" }}>
        <div className="ring" style={{ borderColor: at?.hex }}>
          <canvas ref={loupe} width={96} height={96} />
          <i />
        </div>
        <span>{_t("{0} · 클릭하여 색상 선택 (Esc 취소)", at?.hex.toUpperCase())}</span>
      </div>
    </div>
  );
}

/** Compact stereo level meter (dB scale −60…+6): live bar, falling peak tick, latching clip lamp (click to reset). */
function LevelMeter() {
  const ref = useRef<HTMLCanvasElement>(null);
  const clipped = useRef(false);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const W = cv.width;
    const H = cv.height;
    const barW = W - 10;
    const level = [0, 0];
    const hold = [0, 0];
    const holdAt = [0, 0];
    let raf = 0;
    const draw = (now: number) => {
      const { l, r } = readLevels();
      const lin = [l, r];
      ctx.clearRect(0, 0, W, H);
      for (let ch = 0; ch < 2; ch++) {
        const y = ch * 8 + 1;
        const pos = meterPos(lin[ch]);
        // fast attack, smooth release
        level[ch] = pos > level[ch] ? pos : level[ch] - (level[ch] - pos) * 0.18;
        if (pos >= hold[ch]) {
          hold[ch] = pos;
          holdAt[ch] = now;
        } else if (now - holdAt[ch] > 900) hold[ch] = Math.max(pos, hold[ch] - 0.012);
        if (lin[ch] >= 0.999) clipped.current = true;
        ctx.fillStyle = "rgba(255,255,255,0.09)";
        ctx.fillRect(0, y, barW, 5);
        const w = level[ch] * barW;
        const g = ctx.createLinearGradient(0, 0, barW, 0);
        g.addColorStop(0, "#3fbf8a");
        g.addColorStop(0.7, "#e6c24a");
        g.addColorStop(0.9, "#e5534b");
        ctx.fillStyle = g;
        ctx.fillRect(0, y, w, 5);
        ctx.fillStyle = "#f6ecd0";
        ctx.fillRect(Math.min(barW - 1, hold[ch] * barW), y, 1.5, 5);
      }
      // 0 dB tick
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fillRect(((0 - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB)) * barW, 0, 1, H);
      ctx.fillStyle = clipped.current ? "#ff3b30" : "rgba(255,255,255,0.12)";
      ctx.fillRect(barW + 3, 1, 6, 13);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <canvas
      ref={ref}
      className="level-meter"
      width={110}
      height={15}
      data-tip={_t("오디오 레벨 (L/R)  ·  빨간 표시 = 0dB 초과(클리핑), 클릭하면 초기화")}
      data-tip-pos="top"
      onClick={() => (clipped.current = false)}
    />
  );
}

/** Proxy playback switch; only shown once a project has proxies (or one is being built). */
function ProxyToggle() {
  const mode = useStore((s) => s.proxyMode);
  const media = useStore((s) => s.project.media);
  const busy = useStore((s) => s.proxyBusy.length);
  const count = media.filter((m) => m.proxy).length;
  if (!count && !busy) return null;
  return (
    <button
      className={`proxy-toggle ${mode ? "on" : ""}`}
      onClick={() => setProxyMode(!mode)}
      data-tip={
        busy
          ? _t("프록시 생성 중 ({0}개)…", busy)
          : mode
            ? _t("프록시로 재생 중 — 끄면 원본 화질로 미리보기 (내보내기는 항상 원본)")
            : _t("원본으로 재생 중 — 켜면 저해상도 프록시로 부드럽게 편집")
      }
      data-tip-pos="top"
    >
      {busy ? _t("프록시 생성 중…") : mode ? _t("프록시 ON") : _t("프록시 OFF")}
    </button>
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
        <LevelMeter />
      </div>
      <div className="transport">
        <button className="ibtn" onClick={() => stepFrames(-1)} data-tip={_t("이전 프레임  ←")} data-tip-pos="top">
          <StepBack size={16} strokeWidth={1.8} />
        </button>
        <button className="ibtn play" onClick={togglePlay} data-tip={_t("재생 / 일시정지  Space")} data-tip-pos="top">
          {playing ? <Pause size={20} fill="currentColor" strokeWidth={0} /> : <Play size={20} fill="currentColor" strokeWidth={0} />}
        </button>
        <button className="ibtn" onClick={() => stepFrames(1)} data-tip={_t("다음 프레임  →")} data-tip-pos="top">
          <StepForward size={16} strokeWidth={1.8} />
        </button>
      </div>
      <div className="view-opts">
        <ProxyToggle />
        <select className="thin" value={project.aspect} onChange={(e) => setAspect(e.target.value as AspectPreset)} aria-label={_t("화면 비율")}>
          <option value="16:9">16:9</option>
          <option value="9:16">9:16</option>
          <option value="1:1">1:1</option>
        </select>
        <select
          className="thin"
          value={String(previewZoom)}
          onChange={(e) => setPreviewZoom((e.target.value === "fit" ? "fit" : Number(e.target.value)) as PreviewZoom)}
          aria-label={_t("미리보기 배율")}
        >
          <option value="fit">{_t("맞춤")}</option>
          <option value="0.5">50%</option>
          <option value="1">100%</option>
        </select>
        <button className="ibtn" onClick={toggleFullscreen} data-tip={_t("전체 화면")} data-tip-pos="top-end">
          <Maximize size={15} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  );
}
