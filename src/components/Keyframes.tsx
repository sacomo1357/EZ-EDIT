import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Diamond, Spline, Trash2, X } from "lucide-react";
import { useStore } from "../store";
import { EASE_BEZIER, EASE_LABEL, bezierOf, hasKeyframes, keyAt, segmentKey } from "../lib/keyframes";
import type { Clip, Ease, KfProp } from "../types";
import { _t } from "../lib/i18n";

/**
 * ◇ / ◆ button at the end of a property row.
 * ◇ grey: not animated · ◇ mint: animated, no key here · ◆ mint: key at the playhead.
 * Click adds/removes a key; right-click opens easing presets, the graph editor and navigation.
 */
export function KfButton({ clip, props }: { clip: Clip; props: KfProp[] }) {
  const playhead = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const toggle = useStore((s) => s.toggleKeyframe);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const u = playhead - clip.start;
  const inClip = u >= -1e-6 && u <= clip.duration + 1e-6;
  const animated = props.some((p) => hasKeyframes(clip, p));
  const onKey = props.some((p) => keyAt(clip, p, u, fps));
  const state = onKey ? "on" : animated ? "anim" : "";

  return (
    <>
      <button
        className={`kf-btn ${state}`}
        disabled={!inClip}
        onClick={() => toggle(clip.id, props)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (animated) setMenu({ x: e.clientX, y: e.clientY });
        }}
        title={
          !inClip
            ? _t("재생 헤드가 클립 안에 있어야 키프레임을 추가할 수 있습니다")
            : onKey
              ? _t("키프레임 삭제 (우클릭: 이징·그래프)")
              : _t("현재 위치에 키프레임 추가") + (animated ? _t(" (우클릭: 이징·그래프)") : "")
        }
      >
        <Diamond size={11} strokeWidth={2.2} fill={onKey ? "currentColor" : "none"} />
      </button>
      {menu && <KfMenu clip={clip} props={props} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  );
}

function KfMenu({ clip, props, x, y, onClose }: { clip: Clip; props: KfProp[]; x: number; y: number; onClose: () => void }) {
  const s = useStore.getState();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [onClose]);

  const u = s.playhead - clip.start;
  const seg = segmentKey(clip, props[0], u, s.project.fps);
  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const setEase = (ease: Ease) => props.forEach((p) => s.setKeyEase(clip.id, p, ease));

  return (
    <div className="ctx-menu kf-menu" ref={ref} style={{ left: x, top: y }}>
      <div className="menu-title">{_t("이징")} {seg ? "" : _t("(구간 없음)")}</div>
      {(Object.keys(EASE_LABEL) as (keyof typeof EASE_LABEL)[]).map((e) => (
        <button key={e} disabled={!seg} className={seg?.ease === e ? "current" : ""} onClick={run(() => setEase(e))}>
          <EaseIcon ease={e} />
          {EASE_LABEL[e]}
        </button>
      ))}
      <button
        disabled={!seg}
        className={seg?.ease === "custom" ? "current" : ""}
        onClick={run(() => seg && useStore.setState({ graphEdit: { clipId: clip.id, prop: props[0], keyId: seg.id } }))}
      >
        <Spline size={14} />{_t("그래프 편집…")}</button>
      <div className="divider" />
      <button onClick={run(() => s.gotoKeyframe(clip.id, -1, props[0]))}>
        <ChevronLeft size={14} />{_t("이전 키프레임")}</button>
      <button onClick={run(() => s.gotoKeyframe(clip.id, 1, props[0]))}>
        <ChevronRight size={14} />{_t("다음 키프레임")}</button>
      <div className="divider" />
      <button onClick={run(() => props.forEach((p) => s.clearKeyframes(clip.id, p)))}>
        <Trash2 size={14} />{_t("이 속성의 키프레임 모두 삭제")}</button>
    </div>
  );
}

/** Tiny curve preview for the easing presets. */
function EaseIcon({ ease }: { ease: Ease }) {
  const bz = ease === "hold" || ease === "custom" ? null : EASE_BEZIER[ease];
  const d = bz ? `M1 13 C${1 + bz[0] * 12} ${13 - bz[1] * 12} ${1 + bz[2] * 12} ${13 - bz[3] * 12} 13 1` : "M1 13 H13 V1";
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="ease-icon">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

const G = 220; // graph size in px
const PAD = 28;

/**
 * Bezier speed-curve editor for one keyframe segment. Dragging the two handles reshapes the easing
 * (x stays within 0..1, y may overshoot for bounce-like motion). Changes apply live.
 */
export function GraphEditor() {
  const target = useStore((s) => s.graphEdit);
  const clip = useStore((s) => s.project.clips.find((c) => c.id === s.graphEdit?.clipId));
  const setKeyEase = useStore((s) => s.setKeyEase);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!target || !clip) return null;
  const key = clip.keyframes?.[target.prop]?.find((k) => k.id === target.keyId);
  if (!key) return null;
  const bz = bezierOf(key) ?? [0, 0, 1, 1];

  // graph space: x 0..1 → PAD..PAD+G, y 0..1 → bottom..top (with room for overshoot)
  const toX = (v: number) => PAD + v * G;
  const toY = (v: number) => PAD + G - v * G;
  const close = () => useStore.setState({ graphEdit: null });

  const drag = (which: 0 | 1) => (e: React.PointerEvent) => {
    e.preventDefault();
    const svg = svgRef.current!;
    (e.target as Element).setPointerCapture(e.pointerId);
    // local copy: bz may be a shared preset or a frozen store array
    const cur: [number, number, number, number] = [bz[0], bz[1], bz[2], bz[3]];
    const move = (ev: PointerEvent) => {
      const r = svg.getBoundingClientRect();
      const scale = (G + PAD * 2) / r.width;
      const gx = Math.min(1, Math.max(0, ((ev.clientX - r.left) * scale - PAD) / G));
      const gy = Math.min(1.6, Math.max(-0.6, (PAD + G - (ev.clientY - r.top) * scale) / G));
      cur[which * 2] = Math.round(gx * 100) / 100;
      cur[which * 2 + 1] = Math.round(gy * 100) / 100;
      setKeyEase(clip.id, target.prop, "custom", [...cur], key.id);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const p0 = { x: toX(0), y: toY(0) };
  const p3 = { x: toX(1), y: toY(1) };
  const h1 = { x: toX(bz[0]), y: toY(bz[1]) };
  const h2 = { x: toX(bz[2]), y: toY(bz[3]) };

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal graph-modal" onPointerDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>{_t("속도 그래프")}</h3>
          <button className="ibtn" onClick={close} aria-label={_t("닫기")}>
            <X size={16} />
          </button>
        </header>
        <p className="hint graph-hint">{_t("두 핸들을 끌어 가속·감속을 다듬습니다. 가로축은 시간, 세로축은 진행도입니다.")}</p>
        <svg ref={svgRef} className="graph" viewBox={`0 0 ${G + PAD * 2} ${G + PAD * 2}`}>
          <rect x={PAD} y={PAD} width={G} height={G} className="graph-bg" />
          {[0.25, 0.5, 0.75].map((v) => (
            <g key={v} className="graph-grid">
              <line x1={toX(v)} x2={toX(v)} y1={PAD} y2={PAD + G} />
              <line y1={toY(v)} y2={toY(v)} x1={PAD} x2={PAD + G} />
            </g>
          ))}
          <line x1={p0.x} y1={p0.y} x2={h1.x} y2={h1.y} className="graph-arm" />
          <line x1={p3.x} y1={p3.y} x2={h2.x} y2={h2.y} className="graph-arm" />
          <path
            d={`M${p0.x} ${p0.y} C${h1.x} ${h1.y} ${h2.x} ${h2.y} ${p3.x} ${p3.y}`}
            className="graph-curve"
          />
          <circle cx={p0.x} cy={p0.y} r={4} className="graph-end" />
          <circle cx={p3.x} cy={p3.y} r={4} className="graph-end" />
          <circle cx={h1.x} cy={h1.y} r={7} className="graph-handle" onPointerDown={drag(0)} />
          <circle cx={h2.x} cy={h2.y} r={7} className="graph-handle" onPointerDown={drag(1)} />
        </svg>
        <div className="graph-presets">
          {(["linear", "in", "out", "inout"] as const).map((e) => (
            <button
              key={e}
              className={key.ease === e ? "active" : ""}
              onClick={() => setKeyEase(clip.id, target.prop, e, undefined, key.id)}
              title={EASE_LABEL[e]}
            >
              <EaseIcon ease={e} />
            </button>
          ))}
          <span className="muted small mono">
            ({bz.map((v) => v.toFixed(2)).join(", ")})
          </span>
        </div>
      </div>
    </div>
  );
}
