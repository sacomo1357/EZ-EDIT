import { useEffect, useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Link2, Unlink } from "lucide-react";
import { KfButton } from "./Keyframes";
import { hasKeyframes, propAt } from "../lib/keyframes";
import { trAt } from "../lib/render";
import type { KfProp } from "../types";
import { useStore } from "../store";
import { getMedia } from "../lib/project";
import { timecode } from "../lib/time";
import type { AnimComboType, AnimEdgeType, Clip, ClipAnim, Project, TextAlign } from "../types";
import {
  COMBO_LABEL,
  COMBO_TYPES,
  DEFAULT_COMBO_PERIOD,
  DEFAULT_EDGE_DUR,
  EDGE_LABEL,
  EDGE_TYPES,
  cleanAnim,
  edgeSpans,
} from "../lib/animation";

export default function Inspector() {
  const project = useStore((s) => s.project);
  const selectedId = useStore((s) => s.selectedClipId);
  const clip = project.clips.find((c) => c.id === selectedId);

  return (
    <div className="pane inspector">
      <div className="pane-head">{clip ? clipTitle(clip, project) : "프로젝트"}</div>
      <div className="pane-body scroll">
        {clip ? <ClipInspector key={clip.id} clip={clip} project={project} /> : <ProjectInspector />}
      </div>
    </div>
  );
}

function clipTitle(c: Clip, p: Project) {
  const label = { video: "동영상", image: "이미지", audio: "오디오", text: "텍스트" }[c.type];
  const name = c.name ?? getMedia(p, c.mediaId)?.name ?? "";
  return `${label} · ${name}`;
}

function ClipInspector({ clip, project }: { clip: Clip; project: Project }) {
  const locked = project.tracks.find((t) => t.id === clip.trackId)?.locked;
  const media = getMedia(project, clip.mediaId);
  const hasAudio =
    clip.type === "audio" || (clip.type === "video" && !!media?.hasAudio && !clip.audioDetached);
  const tabs = [
    clip.type === "text" && "text",
    clip.type !== "audio" && "video",
    hasAudio && "audio",
    clip.type !== "audio" && "anim",
  ].filter(Boolean) as ("text" | "video" | "audio" | "anim")[];
  const [tab, setTab] = useState(tabs[0]);
  const active = tabs.includes(tab) ? tab : tabs[0];

  return (
    <fieldset disabled={locked} className="clip-inspector">
      {locked && <p className="note">잠긴 트랙의 클립입니다. 트랙 잠금을 해제하면 편집할 수 있습니다.</p>}
      <div className="sub-tabs">
        {tabs.map((t) => (
          <button key={t} className={active === t ? "active" : ""} onClick={() => setTab(t)}>
            {{ text: "텍스트", video: clip.type === "text" ? "변형" : "동영상", audio: "오디오", anim: "애니메이션" }[t]}
          </button>
        ))}
      </div>
      <div className="meta">
        <span>시작 {timecode(clip.start, project.fps)}</span>
        <span>길이 {timecode(clip.duration, project.fps)}</span>
      </div>
      {active === "video" && <TransformSection clip={clip} project={project} />}
      {active === "audio" && <AudioSection clip={clip} />}
      {active === "text" && <TextSection clip={clip} />}
      {active === "anim" && <AnimSection clip={clip} />}
    </fieldset>
  );
}

const ALIGNS: { id: TextAlign; label: string; Icon: typeof AlignLeft }[] = [
  { id: "left", label: "왼쪽 정렬", Icon: AlignLeft },
  { id: "center", label: "가운데 정렬", Icon: AlignCenter },
  { id: "right", label: "오른쪽 정렬", Icon: AlignRight },
];

const COLOR_COMMIT_MS = 70;

/**
 * Colour swatch whose picker drag stays smooth: the swatch follows the pointer locally and the
 * project (which re-renders timeline, preview and inspector) is updated at most every COLOR_COMMIT_MS,
 * with the final colour always committed.
 */
function ColorInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [local, setLocal] = useState(value);
  const pending = useRef<string | null>(null);
  const timer = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // follow outside changes (undo, another clip) when we are not mid-drag
  useEffect(() => {
    if (pending.current == null && !timer.current) setLocal(value);
  }, [value]);

  const flush = () => {
    timer.current = 0;
    const v = pending.current;
    pending.current = null;
    if (v != null) onChangeRef.current(v);
  };

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      flush();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (
    <input
      type="color"
      className="color-swatch"
      value={local}
      disabled={disabled}
      onChange={(e) => {
        setLocal(e.target.value);
        pending.current = e.target.value;
        if (!timer.current) timer.current = window.setTimeout(flush, COLOR_COMMIT_MS);
      }}
      onBlur={() => {
        window.clearTimeout(timer.current);
        flush();
      }}
    />
  );
}

/**
 * Precise number box: type a value and press Enter (or leave the box) to apply.
 * ↑/↓ nudges by `step`, Shift ×10, Alt ×0.1. Esc restores the current value.
 */
function NumberInput({
  value,
  step = 1,
  onChange,
  className,
}: {
  value: number;
  step?: number;
  onChange: (v: number) => void;
  className?: string;
}) {
  const fmt = (v: number) => String(Number(v.toFixed(3)));
  const [text, setText] = useState(fmt(value));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(fmt(value));
  }, [value]);

  const commit = () => {
    const v = Number(text.replace(",", "."));
    if (Number.isFinite(v)) onChange(v);
    else setText(fmt(value));
  };

  return (
    <input
      className={`num-input ${className ?? ""}`}
      inputMode="decimal"
      value={text}
      onFocus={(e) => {
        editing.current = true;
        e.target.select();
      }}
      onBlur={() => {
        editing.current = false;
        commit();
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setText(fmt(value));
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const mul = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
          const base = Number.isFinite(Number(text)) ? Number(text) : value;
          const next = Number((base + (e.key === "ArrowUp" ? 1 : -1) * step * mul).toFixed(4));
          setText(fmt(next));
          onChange(next);
        }
      }}
    />
  );
}

/* ---------- generic numeric field: slider + number box + reset ---------- */

interface FieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  def?: number;
  onChange: (v: number) => void;
}

/**
 * Slider whose fill starts at its origin: 0 for ranges that span negative values (position,
 * rotation) so a neutral value shows no fill, otherwise the minimum. Double-click resets.
 */
function Slider({
  value,
  min,
  max,
  step,
  def,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  def?: number;
  onChange: (v: number) => void;
}) {
  const v = Math.min(max, Math.max(min, value));
  const origin = min < 0 && max > 0 ? 0 : min;
  const pct = (x: number) => ((x - min) / (max - min)) * 100;
  const a = Math.min(pct(origin), pct(v));
  const b = Math.max(pct(origin), pct(v));
  return (
    <input
      type="range"
      className="slider"
      min={min}
      max={max}
      step={step}
      value={v}
      style={{
        background: `linear-gradient(to right, var(--track) ${a}%, var(--accent) ${a}%, var(--accent) ${b}%, var(--track) ${b}%)`,
      }}
      onChange={(e) => onChange(Number(e.target.value))}
      onDoubleClick={() => def != null && onChange(def)}
      title={def != null ? "더블클릭: 기본값으로" : undefined}
    />
  );
}

/**
 * Label you can drag left/right to change the value (scrubby slider).
 * Shift = ×10, Alt = ×0.1; a plain double-click resets to the default.
 */
function ScrubLabel({
  children,
  value,
  step = 1,
  def,
  onChange,
  className,
}: {
  children: React.ReactNode;
  value: number;
  step?: number;
  def?: number;
  onChange: (v: number) => void;
  className?: string;
}) {
  return (
    <label
      className={`scrub ${className ?? ""}`}
      title={`좌우로 드래그해서 조절${def != null ? " · 더블클릭: 기본값" : ""}`}
      onDoubleClick={() => def != null && onChange(def)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        const x0 = e.clientX;
        const v0 = value;
        let moved = false;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - x0;
          if (!moved && Math.abs(dx) < 3) return;
          moved = true;
          const mul = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
          onChange(Number((v0 + dx * step * mul).toFixed(3)));
        };
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
      }}
    >
      {children}
    </label>
  );
}

/** Keyframe diamond for a row, or an empty slot of the same size when the row can't be animated. */
function KeyframeSlot({ kf }: { kf?: KfTarget }) {
  return kf ? <KfButton clip={kf.clip} props={kf.props} /> : <span className="kf-slot" aria-hidden />;
}

interface KfTarget {
  clip: Clip;
  props: KfProp[];
}

function Field({ label, value, min, max, step = 1, unit, def, onChange, kf }: FieldProps & { kf?: KfTarget }) {
  const shown = Math.round(value / step) * step;
  return (
    <div className="field">
      <ScrubLabel value={value} step={step} def={def} onChange={onChange}>
        {label}
      </ScrubLabel>
      <Slider value={value} min={min} max={max} step={step} def={def} onChange={onChange} />
      <div className="num">
        <NumberInput value={shown} step={step} onChange={onChange} />
        {unit && <span>{unit}</span>}
      </div>
      <KeyframeSlot kf={kf} />
    </div>
  );
}

/** Re-renders with the playhead only while the clip is animated, so static clips stay cheap. */
function useClipTime(clip: Clip) {
  return useStore((s) => (hasKeyframes(clip) ? s.playhead : clip.start));
}

/** One row holding two scrubby number boxes, e.g. Position [X][Y]. */
function XYField({
  label,
  x,
  y,
  unit,
  step = 1,
  def,
  onX,
  onY,
  kf,
}: {
  label: string;
  x: number;
  y: number;
  unit: string;
  step?: number;
  def: number;
  onX: (v: number) => void;
  onY: (v: number) => void;
  kf?: KfTarget;
}) {
  return (
    <div className="xy-field">
      <span className="xy-label">{label}</span>
      {(
        [
          ["X", x, onX],
          ["Y", y, onY],
        ] as const
      ).map(([axis, v, set]) => (
        <div key={axis} className="xy-box">
          <ScrubLabel className="axis" value={v} step={step} def={def} onChange={set}>
            {axis}
          </ScrubLabel>
          <NumberInput value={v} step={step} onChange={set} />
          <em>{unit}</em>
        </div>
      ))}
      <KeyframeSlot kf={kf} />
    </div>
  );
}

function Section({ title, children, onReset }: { title: string; children: React.ReactNode; onReset?: () => void }) {
  return (
    <section className="section">
      <header>
        <h4>{title}</h4>
        {onReset && (
          <button className="link" onClick={onReset}>
            초기화
          </button>
        )}
      </header>
      {children}
    </section>
  );
}

function TransformSection({ clip }: { clip: Clip; project?: Project }) {
  const update = useStore((s) => s.updateTransform);
  // shown values follow the keyframes at the playhead
  const tr = trAt(clip, useClipTime(clip));
  const k = (prop: string) => `${clip.id}-${prop}`;
  const kf = (...props: KfProp[]): KfTarget => ({ clip, props });
  const sx = tr.scaleX ?? 1;
  const sy = tr.scaleY ?? 1;
  // uniform scale is on unless the clip already has different width/height stretch
  const [unlinked, setUnlinked] = useState(Math.abs(sx - sy) > 1e-6);
  const canUnlink = clip.type !== "text";

  const toggleLink = () => {
    if (unlinked) {
      // re-link: fold the larger stretch into the uniform scale so the clip doesn't shrink
      const m = Math.max(sx, sy);
      update(clip.id, { scale: Math.max(0.01, tr.scale * m), scaleX: 1, scaleY: 1 });
    }
    setUnlinked(!unlinked);
  };
  // width / height in % of the base size (scale × stretch)
  const setW = (v: number) => update(clip.id, { scaleX: Math.max(0.01, v / 100 / tr.scale) }, k("sx"));
  const setH = (v: number) => update(clip.id, { scaleY: Math.max(0.01, v / 100 / tr.scale) }, k("sy"));

  return (
    <>
      <Section
        title="변형"
        onReset={() =>
          update(clip.id, { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 })
        }
      >
        <XYField
          label="위치"
          x={Math.round(tr.x)}
          y={Math.round(tr.y)}
          unit="px"
          def={0}
          onX={(v) => update(clip.id, { x: v }, k("x"))}
          onY={(v) => update(clip.id, { y: v }, k("y"))}
          kf={kf("x", "y")}
        />
        <div className="scale-block">
          {canUnlink && (
            <button
              className={`link-toggle ${unlinked ? "" : "on"}`}
              onClick={toggleLink}
              data-tip={unlinked ? "균일 크기 켜기" : "균일 크기 끄기 (가로/세로 따로)"}
              aria-label="균일 크기"
            >
              {unlinked ? <Unlink size={13} /> : <Link2 size={13} />}
            </button>
          )}
          {!unlinked || !canUnlink ? (
            <Field
              label="크기"
              value={tr.scale * 100}
              min={1}
              max={500}
              def={100}
              unit="%"
              onChange={(v) => update(clip.id, { scale: Math.max(0.01, v / 100) }, k("scale"))}
              kf={kf("scale")}
            />
          ) : (
            <>
              <Field label="가로" value={tr.scale * sx * 100} min={1} max={500} def={100} unit="%" onChange={setW} kf={kf("scaleX")} />
              <Field label="세로" value={tr.scale * sy * 100} min={1} max={500} def={100} unit="%" onChange={setH} kf={kf("scaleY")} />
            </>
          )}
        </div>
        <Field
          label="회전"
          value={tr.rotation}
          min={-360}
          max={360}
          def={0}
          unit="°"
          onChange={(v) => update(clip.id, { rotation: v }, k("rot"))}
          kf={kf("rotation")}
        />
        <XYField
          label="기준점"
          x={Math.round(tr.anchorX * 1000) / 10}
          y={Math.round(tr.anchorY * 1000) / 10}
          unit="%"
          def={50}
          step={0.5}
          onX={(v) => update(clip.id, { anchorX: v / 100 }, k("ax"))}
          onY={(v) => update(clip.id, { anchorY: v / 100 }, k("ay"))}
        />
      </Section>
      <Section title="혼합" onReset={() => update(clip.id, { opacity: 1 })}>
        <Field
          label="불투명도"
          value={tr.opacity * 100}
          min={0}
          max={100}
          def={100}
          unit="%"
          onChange={(v) => update(clip.id, { opacity: Math.min(1, Math.max(0, v / 100)) }, k("op"))}
          kf={kf("opacity")}
        />
      </Section>
    </>
  );
}

/**
 * Animation presets: entrance (In), exit (Out) and a looping Combo, each with its length.
 * They play on top of the transform and keyframes without changing them.
 */
function AnimSection({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip);
  const a: ClipAnim = clip.anim ?? {};
  const set = (patch: Partial<ClipAnim>, key?: string) =>
    updateClip(clip.id, { anim: cleanAnim({ ...a, ...patch }) }, key ? `${clip.id}-anim-${key}` : undefined);
  type Edge = ClipAnim["in"];
  const setEdge = (slot: "in" | "out", v: Edge, key?: string) => set(slot === "in" ? { in: v } : { out: v }, key);
  const { inD, outD } = edgeSpans(clip);
  const maxEdge = Math.max(0.1, Math.round(clip.duration * 10) / 10);
  const edge = (slot: "in" | "out") => {
    const cur = a[slot];
    const eff = slot === "in" ? inD : outD;
    return (
      <Section title={slot === "in" ? "등장 (In)" : "퇴장 (Out)"} onReset={cur ? () => setEdge(slot, undefined) : undefined}>
        <div className="anim-grid">
          <button className={!cur ? "active" : ""} onClick={() => setEdge(slot, undefined)}>
            없음
          </button>
          {EDGE_TYPES.map((t: AnimEdgeType) => (
            <button
              key={t}
              className={cur?.type === t ? "active" : ""}
              onClick={() => setEdge(slot, { type: t, duration: cur?.duration ?? Math.min(DEFAULT_EDGE_DUR, clip.duration / 2) })}
            >
              {EDGE_LABEL[slot][t]}
            </button>
          ))}
        </div>
        {cur && (
          <>
            <Field
              label="길이"
              value={cur.duration}
              min={0.1}
              max={maxEdge}
              step={0.1}
              def={DEFAULT_EDGE_DUR}
              unit="초"
              onChange={(v) => setEdge(slot, { ...cur, duration: Math.max(0.05, Math.min(clip.duration, v)) }, slot)}
            />
            {eff < cur.duration - 1e-3 && (
              <p className="hint">등장·퇴장이 클립보다 길어 {eff.toFixed(2)}초로 줄여 재생합니다.</p>
            )}
          </>
        )}
      </Section>
    );
  };
  const combo = a.combo;
  return (
    <>
      {edge("in")}
      {edge("out")}
      <Section title="콤보 (반복)" onReset={combo ? () => set({ combo: undefined }) : undefined}>
        <div className="anim-grid">
          <button className={!combo ? "active" : ""} onClick={() => set({ combo: undefined })}>
            없음
          </button>
          {COMBO_TYPES.map((t: AnimComboType) => (
            <button
              key={t}
              className={combo?.type === t ? "active" : ""}
              onClick={() => set({ combo: { type: t, period: combo?.period ?? DEFAULT_COMBO_PERIOD } })}
            >
              {COMBO_LABEL[t]}
            </button>
          ))}
        </div>
        {combo && (
          <Field
            label="주기"
            value={combo.period}
            min={0.2}
            max={10}
            step={0.1}
            def={DEFAULT_COMBO_PERIOD}
            unit="초"
            onChange={(v) => set({ combo: { ...combo, period: Math.max(0.1, v) } }, "combo")}
          />
        )}
      </Section>
    </>
  );
}

function AudioSection({ clip }: { clip: Clip }) {
  const update = useStore((s) => s.updateAudio);
  const detach = useStore((s) => s.detachAudio);
  const a = clip.audio;
  const k = (prop: string) => `${clip.id}-a-${prop}`;
  const maxFade = Math.min(10, clip.duration);
  const volume = propAt(clip, "volumeDb", useClipTime(clip) - clip.start);
  return (
    <Section title="기본" onReset={() => update(clip.id, { volumeDb: 0, fadeIn: 0, fadeOut: 0 })}>
      <Field
        label="볼륨"
        value={volume}
        min={-60}
        max={20}
        step={0.1}
        def={0}
        unit="dB"
        onChange={(v) => update(clip.id, { volumeDb: v }, k("vol"))}
        kf={{ clip, props: ["volumeDb"] }}
      />
      <Field label="페이드 인" value={a.fadeIn} min={0} max={maxFade} step={0.1} def={0} unit="s" onChange={(v) => update(clip.id, { fadeIn: v }, k("fi"))} />
      <Field label="페이드 아웃" value={a.fadeOut} min={0} max={maxFade} step={0.1} def={0} unit="s" onChange={(v) => update(clip.id, { fadeOut: v }, k("fo"))} />
      {a.volumeDb > 0 && <p className="note">미리보기는 0dB까지만 증폭되며, 내보내기에는 설정값이 그대로 적용됩니다.</p>}
      {clip.type === "video" && (
        <button className="wide" onClick={() => detach(clip.id)}>
          오디오 분리 (별도 트랙으로 추출)
        </button>
      )}
    </Section>
  );
}

function TextSection({ clip }: { clip: Clip }) {
  const update = useStore((s) => s.updateText);
  const fonts = useStore((s) => s.fonts);
  const updateTransform = useStore((s) => s.updateTransform);
  const applyStyle = useStore((s) => s.applyTextStyleToTrack);
  const project = useStore((s) => s.project);
  const t = clip.text!;
  const k = (prop: string) => `${clip.id}-t-${prop}`;
  const fontList = fonts.includes(t.fontFamily) ? fonts : [t.fontFamily, ...fonts];
  const posTr = trAt(clip, useClipTime(clip));
  const moveTo = (patch: { x?: number; y?: number }) => updateTransform(clip.id, patch, `${clip.id}-pos`);
  const siblings = project.clips.filter((c) => c.trackId === clip.trackId && c.type === "text" && c.id !== clip.id).length;
  return (
    <>
      <Section title="내용">
        <textarea
          className="text-input"
          rows={3}
          value={t.text}
          onChange={(e) => update(clip.id, { text: e.target.value }, k("text"))}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const el = e.currentTarget;
            if (!(e.ctrlKey || e.metaKey)) {
              // Enter finishes editing; Ctrl+Enter inserts a line break
              el.blur();
              return;
            }
            const { selectionStart: a, selectionEnd: b, value } = el;
            const next = `${value.slice(0, a)}\n${value.slice(b)}`;
            update(clip.id, { text: next }, k("text"));
            requestAnimationFrame(() => el.setSelectionRange(a + 1, a + 1));
          }}
          placeholder="Ctrl+Enter로 줄바꿈"
        />
      </Section>
      <Section title="위치">
        <div className="pos-grid">
          <label>
            <span>X</span>
            <NumberInput value={Math.round(posTr.x)} onChange={(v) => moveTo({ x: v })} />
            <em>px</em>
          </label>
          <label>
            <span>Y</span>
            <NumberInput value={Math.round(posTr.y)} onChange={(v) => moveTo({ y: v })} />
            <em>px</em>
          </label>
        </div>
        <div className="row quick">
          <button onClick={() => moveTo({ x: 0 })}>가로 가운데</button>
          <button onClick={() => moveTo({ y: 0 })}>세로 가운데</button>
          <button onClick={() => moveTo({ x: 0, y: Math.round(project.height / 2 - project.height * 0.12) })}>하단 자막 위치</button>
        </div>
        <p className="hint">값을 입력하고 Enter · ↑↓ 1px · Shift+↑↓ 10px · 화면 중앙이 0</p>
      </Section>
      <Section title="글꼴">
        <div className="row">
          <select value={t.fontFamily} onChange={(e) => update(clip.id, { fontFamily: e.target.value })} style={{ fontFamily: t.fontFamily }}>
            {fontList.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        <Field label="크기" value={t.fontSize} min={8} max={400} def={96} unit="px" onChange={(v) => update(clip.id, { fontSize: Math.max(1, v) }, k("size"))} />
        <div className="row">
          <label className="lbl">색상</label>
          <ColorInput value={t.color} onChange={(v) => update(clip.id, { color: v }, k("color"))} />
          <div className="icon-group">
            <button className={t.bold ? "active" : ""} onClick={() => update(clip.id, { bold: !t.bold })} data-tip="굵게">
              <Bold size={15} strokeWidth={2.2} />
            </button>
            <button className={t.italic ? "active" : ""} onClick={() => update(clip.id, { italic: !t.italic })} data-tip="기울임">
              <Italic size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
        <div className="row">
          <label className="lbl">상자</label>
          {t.boxWidth || t.boxHeight ? (
            <>
              <span className="muted small grow">
                {t.boxWidth ? `폭 ${t.boxWidth}px` : "폭 자동"} · {t.boxHeight ? `높이 ${t.boxHeight}px` : "높이 자동"}
              </span>
              <button className="link" onClick={() => update(clip.id, { boxWidth: undefined, boxHeight: undefined })}>
                자동 크기로
              </button>
            </>
          ) : (
            <span className="muted small">자동 — 미리보기에서 변 핸들을 끌면 상자 크기를 정할 수 있어요</span>
          )}
        </div>
        <div className="row">
          <label className="lbl">정렬</label>
          <div className="icon-group">
            {ALIGNS.map(({ id, label, Icon }) => (
              <button key={id} className={t.align === id ? "active" : ""} onClick={() => update(clip.id, { align: id })} data-tip={label}>
                <Icon size={16} strokeWidth={1.8} />
              </button>
            ))}
          </div>
        </div>
      </Section>
      <Section title="외곽선">
        <div className="row">
          <label className="lbl">색상</label>
          <ColorInput value={t.strokeColor} onChange={(v) => update(clip.id, { strokeColor: v }, k("sc"))} />
        </div>
        <Field label="두께" value={t.strokeWidth} min={0} max={40} def={0} unit="px" onChange={(v) => update(clip.id, { strokeWidth: Math.max(0, v) }, k("sw"))} />
      </Section>
      <Section title="그림자">
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={!!t.shadowEnabled}
              onChange={(e) => update(clip.id, { shadowEnabled: e.target.checked })}
            />{" "}
            사용
          </label>
          <ColorInput
            value={t.shadowColor ?? "#000000"}
            onChange={(v) => update(clip.id, { shadowColor: v }, k("shc"))}
            disabled={!t.shadowEnabled}
          />
        </div>
        {t.shadowEnabled && (
          <>
            <div className="row">
              <label className="lbl">방향</label>
              <AngleDial value={t.shadowAngle ?? 45} onChange={(v) => update(clip.id, { shadowAngle: v }, k("sha"))} />
              <NumberInput
                className="short"
                value={t.shadowAngle ?? 45}
                onChange={(v) => update(clip.id, { shadowAngle: ((Math.round(v) % 360) + 360) % 360 }, k("sha"))}
              />
              <span className="muted small">°</span>
            </div>
            <Field label="거리" value={t.shadowDistance ?? 6} min={0} max={80} def={6} unit="px" onChange={(v) => update(clip.id, { shadowDistance: Math.max(0, v) }, k("shd"))} />
            <Field label="흐림" value={t.shadowBlur ?? 8} min={0} max={60} def={8} unit="px" onChange={(v) => update(clip.id, { shadowBlur: Math.max(0, v) }, k("shb"))} />
            <Field
              label="불투명도"
              value={(t.shadowOpacity ?? 0.6) * 100}
              min={0}
              max={100}
              def={60}
              unit="%"
              onChange={(v) => update(clip.id, { shadowOpacity: Math.min(1, Math.max(0, v / 100)) }, k("sho"))}
            />
          </>
        )}
      </Section>
      <Section title="배경 상자">
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={t.bgEnabled} onChange={(e) => update(clip.id, { bgEnabled: e.target.checked })} /> 사용
          </label>
          <ColorInput value={t.bgColor} onChange={(v) => update(clip.id, { bgColor: v }, k("bgc"))} disabled={!t.bgEnabled} />
        </div>
        {t.bgEnabled && (
          <>
            <Field label="투명도" value={t.bgOpacity * 100} min={0} max={100} def={60} unit="%" onChange={(v) => update(clip.id, { bgOpacity: v / 100 }, k("bgo"))} />
            <Field label="여백" value={t.bgPadding} min={0} max={120} def={24} unit="px" onChange={(v) => update(clip.id, { bgPadding: Math.max(0, v) }, k("bgp"))} />
            <Field label="둥글기" value={t.bgRadius} min={0} max={120} def={16} unit="px" onChange={(v) => update(clip.id, { bgRadius: Math.max(0, v) }, k("bgr"))} />
          </>
        )}
      </Section>
      {siblings > 0 && (
        <Section title="일괄 적용">
          <button className="wide" onClick={() => applyStyle(clip.id)}>
            이 트랙의 텍스트 {siblings}개에 같은 스타일 적용
          </button>
          <p className="hint">글꼴·크기·색·외곽선·배경·그림자와 Y 위치를 복사합니다. 내용은 그대로 둡니다.</p>
        </Section>
      )}
    </>
  );
}

/** Click or drag around the dial to point the shadow; snaps to 15° with Shift. */
function AngleDial({ value, onChange }: { value: number; onChange: (deg: number) => void }) {
  const set = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    let deg = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI;
    deg = (Math.round(deg) + 360) % 360;
    if (e.shiftKey) deg = (Math.round(deg / 15) * 15) % 360;
    onChange(deg);
  };
  const rad = (value * Math.PI) / 180;
  return (
    <div
      className="angle-dial"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        set(e);
      }}
      onPointerMove={(e) => e.buttons & 1 && set(e)}
      title="드래그해서 그림자 방향 지정 (Shift: 15° 단위)"
    >
      <span className="dot" style={{ left: `${50 + Math.cos(rad) * 36}%`, top: `${50 + Math.sin(rad) * 36}%` }} />
    </div>
  );
}

function ProjectInspector() {
  const project = useStore((s) => s.project);
  const edit = useStore((s) => s.edit);
  const setAspect = useStore((s) => s.setAspect);
  return (
    <div className="project-info">
      <Section title="프로젝트 설정">
        <div className="row">
          <label className="lbl">이름</label>
          <input
            className="grow"
            value={project.name}
            onChange={(e) => edit((p) => void (p.name = e.target.value), "pname")}
          />
        </div>
        <div className="row">
          <label className="lbl">화면 비율</label>
          <div className="seg">
            {(["16:9", "9:16", "1:1"] as const).map((a) => (
              <button key={a} className={project.aspect === a ? "active" : ""} onClick={() => setAspect(a)}>
                {a}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <label className="lbl">프레임</label>
          <div className="seg">
            {[24, 25, 30, 60].map((f) => (
              <button key={f} className={project.fps === f ? "active" : ""} onClick={() => edit((p) => void (p.fps = f))}>
                {f}
              </button>
            ))}
          </div>
        </div>
        <p className="muted small">
          캔버스 {project.width}×{project.height} · 미디어 {project.media.length}개 · 클립 {project.clips.length}개
        </p>
      </Section>
      <p className="empty small">타임라인에서 클립을 선택하면 세부 속성이 여기에 표시됩니다.</p>
    </div>
  );
}
