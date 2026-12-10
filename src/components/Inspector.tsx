import { useEffect, useMemo, useRef, useState } from "react";
import { enabledLuts, useExtensions } from "../lib/extensions";
import { optionValue, usePlugins } from "../lib/plugins/registry";
import type { ParamDef, SectionItem } from "../lib/plugins/registry";
import { PluginView } from "./PluginView";
import { useSettings } from "../lib/settings";
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Link2, Pipette, Unlink } from "lucide-react";
import { KfButton } from "./Keyframes";
import { colorProp, hasKeyframes, propAt } from "../lib/keyframes";
import { trAt } from "../lib/render";
import type { KfProp } from "../types";
import { useStore } from "../store";
import { contentLength, getMedia, hasSpeed, isFreeze, speedOf } from "../lib/project";
import { compoundHasAudio } from "../lib/compound";
import { timecode } from "../lib/time";
import { open } from "@tauri-apps/plugin-dialog";
import { basename } from "../lib/backend";
import { FILTERS, FILTER_BY_ID, FILTER_GROUPS } from "../lib/filters";
import { COLOR_FIELDS, DEFAULT_COLOR, colorAnimated, loadLut, ownColorAt, takesColor } from "../lib/color";
import type { ColorKfKey } from "../lib/keyframes";
import {
  CURVE_CHANNELS,
  HSL_BANDS,
  IDENTITY_CURVE,
  NEUTRAL_HSL,
  NEUTRAL_WHEEL,
  WHEEL_RANGES,
  curveTable,
  isIdentityCurve,
  isNeutralHsl,
  isNeutralWheel,
} from "../lib/grade";
import type {
  AnimComboType,
  AnimEdgeType,
  BlendMode,
  SpeedPoint,
  Clip,
  ClipAnim,
  ClipColor,
  ColorWheel,
  CurveChannel,
  CurvePoint,
  HslBand,
  WheelRange,
  MaskShape,
  Project,
  TextAlign,
} from "../types";
import {
  BLEND_LABEL,
  BLEND_MODES,
  DEFAULT_CHROMA,
  DEFAULT_MOTION_BLUR,
  MASK_LABEL,
  MASK_SHAPES,
  clipBox,
  fxState,
  maskAt,
} from "../lib/effects";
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
import {
  DEFAULT_TRANSITION_DUR,
  MIN_TRANSITION_DUR,
  TRANSITION_LABEL,
  maxTransitionDur,
  prevAdjacent,
} from "../lib/transitions";
import { _t } from "../lib/i18n";

export default function Inspector() {
  const project = useStore((s) => s.project);
  const selectedId = useStore((s) => s.selectedClipId);
  const transId = useStore((s) => s.selectedTransId);
  const clip = project.clips.find((c) => c.id === selectedId);
  const transClip = transId ? project.clips.find((c) => c.id === transId && c.transIn) : undefined;

  return (
    <div className="pane inspector">
      <div className="pane-head">
        {transClip ? _t("전환 · {0}", TRANSITION_LABEL[transClip.transIn!.type]) : clip ? clipTitle(clip, project) : _t("프로젝트")}
      </div>
      <div className="pane-body scroll">
        {transClip ? (
          <TransitionInspector key={transClip.id} clip={transClip} project={project} />
        ) : clip ? (
          <ClipInspector key={clip.id} clip={clip} project={project} />
        ) : (
          <ProjectInspector />
        )}
      </div>
    </div>
  );
}

function clipTitle(c: Clip, p: Project) {
  const label = { video: _t("동영상"), image: _t("이미지"), audio: _t("오디오"), text: _t("텍스트"), adjustment: _t("조정 레이어"), compound: _t("컴파운드") }[c.type];
  const name = c.name ?? getMedia(p, c.mediaId)?.name ?? "";
  return `${label} · ${name}`;
}

function ClipInspector({ clip, project }: { clip: Clip; project: Project }) {
  const locked = project.tracks.find((t) => t.id === clip.trackId)?.locked;
  const media = getMedia(project, clip.mediaId);
  const hasAudio =
    clip.type === "audio" ||
    (clip.type === "video" && !!media?.hasAudio && !clip.audioDetached) ||
    (clip.type === "compound" && compoundHasAudio(project, clip));
  const adj = clip.type === "adjustment";
  type InspTab = "text" | "video" | "color" | "speed" | "audio" | "anim" | "plugin";
  const pluginSections = usePlugins((s) => s.sections).filter((x) => !x.when || x.when(clip));
  const fxCapable = clip.type !== "audio" && !adj;
  const hasEffects = usePlugins((s) => s.effects.length > 0);
  const tabs = [
    clip.type === "text" && "text",
    clip.type !== "audio" && !adj && "video",
    takesColor(clip) && "color",
    (clip.type === "video" || clip.type === "audio") && "speed",
    hasAudio && "audio",
    clip.type !== "audio" && !adj && "anim",
    (pluginSections.length > 0 || (fxCapable && (hasEffects || !!clip.fx?.length))) && "plugin",
  ].filter(Boolean) as InspTab[];
  const [tab, setTab] = useState<InspTab>(tabs[0]);
  const active = tabs.includes(tab) ? tab : tabs[0];

  return (
    <fieldset disabled={locked} className="clip-inspector">
      {locked && <p className="note">{_t("잠긴 트랙의 클립입니다. 트랙 잠금을 해제하면 편집할 수 있습니다.")}</p>}
      <div className="sub-tabs">
        {tabs.map((t) => (
          <button key={t} className={active === t ? "active" : ""} onClick={() => setTab(t)}>
            {
              {
                text: _t("텍스트"),
                video: clip.type === "text" ? _t("변형") : _t("동영상"),
                color: _t("색보정"),
                speed: _t("속도"),
                audio: _t("오디오"),
                anim: _t("애니메이션"),
                plugin: _t("플러그인"),
              }[t]
            }
          </button>
        ))}
      </div>
      <div className="meta">
        <span>{_t("시작 {0}", timecode(clip.start, project.fps))}</span>
        <span>{_t("길이 {0}", timecode(clip.duration, project.fps))}</span>
      </div>
      {active === "video" && clip.type === "compound" && <CompoundSection clip={clip} />}
      {active === "video" && <TransformSection clip={clip} project={project} />}
      {active === "video" && <MotionBlurSection clip={clip} />}
      {active === "video" && clip.type !== "text" && <ChromaSection clip={clip} />}
      {active === "video" && <MaskSection clip={clip} project={project} />}
      {active === "color" && <ColorSection clip={clip} />}
      {active === "speed" && <SpeedSection clip={clip} />}
      {active === "audio" && <AudioSection clip={clip} />}
      {active === "text" && <TextSection clip={clip} />}
      {active === "anim" && <AnimSection clip={clip} />}
      {active === "plugin" && <PluginTab clip={clip} project={project} sections={pluginSections} fxCapable={fxCapable} />}
    </fieldset>
  );
}

/* ---------- plugins ---------- */

/** The inspector tab plugins use: effects added to this clip, then the sections plugins contributed. */
function PluginTab({
  clip,
  project,
  sections,
  fxCapable,
}: {
  clip: Clip;
  project: Project;
  sections: SectionItem[];
  fxCapable: boolean;
}) {
  const ctx = useMemo(() => ({ clip, project }), [clip, project]);
  return (
    <>
      {fxCapable && <PluginFxSection clip={clip} />}
      {sections.map((sec) => (
        <Section key={`${sec.pluginId}:${sec.id}`} title={sec.title}>
          <PluginView pluginId={sec.pluginId} spec={sec} ctx={ctx} />
        </Section>
      ))}
    </>
  );
}

/** Per-clip effects supplied by plugins; each effect's controls are generated from the params it declared. */
function PluginFxSection({ clip }: { clip: Clip }) {
  const effects = usePlugins((s) => s.effects);
  const plugins = usePlugins((s) => s.plugins);
  const add = useStore((s) => s.addClipFx);
  const update = useStore((s) => s.updateClipFx);
  const remove = useStore((s) => s.removeClipFx);
  const toggle = useStore((s) => s.toggleClipFx);
  const [pick, setPick] = useState("");
  const list = clip.fx ?? [];
  const chosen = effects.some((e) => e.fullId === pick) ? pick : (effects[0]?.fullId ?? "");
  return (
    <Section title={_t("플러그인 효과")}>
      {list.length === 0 && <p className="note-plain">{_t("아래에서 효과를 추가하면 이 클립의 그림에 순서대로 적용됩니다.")}</p>}
      {list.map((fx, i) => {
        const def = effects.find((e) => e.fullId === fx.id);
        const pid = fx.id.split(":")[0];
        const owner = plugins.find((p) => p.id === pid)?.name ?? pid;
        return (
          <div key={i} className={`fx-card ${fx.off ? "off" : ""}`}>
            <div className="fx-head">
              <strong>{def?.name ?? fx.id}</strong>
              {!def && <em className="fx-missing">{_t("(플러그인 꺼짐 · {0})", owner)}</em>}
              {def && !def.ffmpeg && <em className="fx-missing" title={_t("내보내기에는 반영되지 않습니다")}>{_t("미리보기 전용")}</em>}
              <span className="spacer" />
              <button className="link" onClick={() => toggle(clip.id, i)}>
                {fx.off ? _t("켜기") : _t("끄기")}
              </button>
              <button className="link" onClick={() => remove(clip.id, i)}>
                {_t("삭제")}</button>
            </div>
            {def?.params.map((p) => (
              <ParamControl
                key={p.key}
                def={p}
                value={fx.params[p.key]}
                onChange={(v) => update(clip.id, i, { [p.key]: v }, `fx-${clip.id}-${i}-${p.key}`)}
              />
            ))}
          </div>
        );
      })}
      {effects.length > 0 ? (
        <div className="fx-add">
          <select value={chosen} onChange={(e) => setPick(e.target.value)}>
            {effects.map((e) => (
              <option key={e.fullId} value={e.fullId}>
                {e.name}
              </option>
            ))}
          </select>
          <button className="wide" onClick={() => chosen && add(clip.id, chosen)}>
            {_t("효과 추가")}</button>
        </div>
      ) : (
        <p className="note-plain">{_t("사용할 수 있는 효과가 없습니다. 환경설정 → 플러그인에서 효과를 제공하는 플러그인을 켜세요.")}</p>
      )}
    </Section>
  );
}

/** One control of a plugin effect, picked from its declared type. */
function ParamControl({ def, value, onChange }: { def: ParamDef; value: unknown; onChange: (v: number | boolean | string) => void }) {
  const type = def.type ?? "number";
  const label = def.label ?? def.key;
  if (type === "boolean") {
    return (
      <label className="check-row">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
        <span>{label}</span>
      </label>
    );
  }
  if (type === "select") {
    return (
      <div className="field-row">
        <span className="field-label">{label}</span>
        <select value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          {(def.options ?? []).map((o) => {
            const v = optionValue(o);
            return (
              <option key={String(v)} value={String(v)}>
                {typeof o === "object" ? o.label : String(o)}
              </option>
            );
          })}
        </select>
      </div>
    );
  }
  if (type === "color") {
    return (
      <div className="field-row">
        <span className="field-label">{label}</span>
        <ColorInput value={typeof value === "string" ? value : "#ffffff"} onChange={onChange} />
      </div>
    );
  }
  if (type === "text") {
    return (
      <div className="field-row">
        <span className="field-label">{label}</span>
        <input type="text" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      </div>
    );
  }
  const min = def.min ?? 0;
  const max = def.max ?? Math.max(100, min + 1);
  const step = def.step ?? (max - min <= 10 ? 0.01 : 1);
  return (
    <Field
      label={label}
      value={typeof value === "number" ? value : Number(def.default ?? min)}
      min={min}
      max={max}
      step={step}
      unit={def.unit}
      def={typeof def.default === "number" ? def.default : undefined}
      onChange={(v) => onChange(Math.min(max, Math.max(min, v)))}
    />
  );
}

const ALIGNS: { id: TextAlign; label: string; Icon: typeof AlignLeft }[] = [
  { id: "left", label: _t("왼쪽 정렬"), Icon: AlignLeft },
  { id: "center", label: _t("가운데 정렬"), Icon: AlignCenter },
  { id: "right", label: _t("오른쪽 정렬"), Icon: AlignRight },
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
      title={def != null ? _t("더블클릭: 기본값으로") : undefined}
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
      title={_t("좌우로 드래그해서 조절{0}", def != null ? _t(" · 더블클릭: 기본값") : "")}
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
            {_t("초기화")}</button>
        )}
      </header>
      {children}
    </section>
  );
}

function TransformSection({ clip }: { clip: Clip; project?: Project }) {
  const update = useStore((s) => s.updateTransform);
  const updateClip = useStore((s) => s.updateClip);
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
        title={_t("변형")}
        onReset={() =>
          update(clip.id, { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 })
        }
      >
        <XYField
          label={_t("위치")}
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
              data-tip={unlinked ? _t("균일 크기 켜기") : _t("균일 크기 끄기 (가로/세로 따로)")}
              aria-label={_t("균일 크기")}
            >
              {unlinked ? <Unlink size={13} /> : <Link2 size={13} />}
            </button>
          )}
          {!unlinked || !canUnlink ? (
            <Field
              label={_t("크기")}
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
              <Field label={_t("가로")} value={tr.scale * sx * 100} min={1} max={500} def={100} unit="%" onChange={setW} kf={kf("scaleX")} />
              <Field label={_t("세로")} value={tr.scale * sy * 100} min={1} max={500} def={100} unit="%" onChange={setH} kf={kf("scaleY")} />
            </>
          )}
        </div>
        <Field
          label={_t("회전")}
          value={tr.rotation}
          min={-360}
          max={360}
          def={0}
          unit="°"
          onChange={(v) => update(clip.id, { rotation: v }, k("rot"))}
          kf={kf("rotation")}
        />
        <XYField
          label={_t("기준점")}
          x={Math.round(tr.anchorX * 1000) / 10}
          y={Math.round(tr.anchorY * 1000) / 10}
          unit="%"
          def={50}
          step={0.5}
          onX={(v) => update(clip.id, { anchorX: v / 100 }, k("ax"))}
          onY={(v) => update(clip.id, { anchorY: v / 100 }, k("ay"))}
        />
      </Section>
      <Section
        title={_t("혼합")}
        onReset={() => {
          update(clip.id, { opacity: 1 });
          updateClip(clip.id, { blend: undefined });
        }}
      >
        <Field
          label={_t("불투명도")}
          value={tr.opacity * 100}
          min={0}
          max={100}
          def={100}
          unit="%"
          onChange={(v) => update(clip.id, { opacity: Math.min(1, Math.max(0, v / 100)) }, k("op"))}
          kf={kf("opacity")}
        />
        <div className="row">
          <span className="lbl">{_t("블렌딩")}</span>
          <select
            className="thin"
            value={clip.blend ?? "normal"}
            onChange={(e) => updateClip(clip.id, { blend: e.target.value === "normal" ? undefined : (e.target.value as BlendMode) })}
          >
            {BLEND_MODES.map((b) => (
              <option key={b} value={b}>
                {BLEND_LABEL[b]}
              </option>
            ))}
          </select>
        </div>
      </Section>
    </>
  );
}

/** Temporal motion blur: blends consecutive frames according to shutter angle and blend strength. */
function MotionBlurSection({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip);
  const mb = clip.motionBlur;
  const set = (patch: Partial<NonNullable<Clip["motionBlur"]>>, key?: string) =>
    updateClip(clip.id, { motionBlur: { ...DEFAULT_MOTION_BLUR, ...mb, ...patch } }, key ? `${clip.id}-mb-${key}` : undefined);
  return (
    <Section title={_t("모션 블러")} onReset={mb ? () => updateClip(clip.id, { motionBlur: undefined }) : undefined}>
      <label className="check">
        <input type="checkbox" checked={!!mb?.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {_t("모션 블러 사용")}</label>
      {mb?.enabled && (
        <>
          <Field
            label={_t("셔터 각도")}
            value={mb.shutterAngle ?? 180}
            min={0}
            max={360}
            def={180}
            unit="°"
            onChange={(v) => set({ shutterAngle: Math.min(360, Math.max(0, v)) }, "angle")}
          />
          <Field
            label={_t("블렌드 강도")}
            value={mb.blend ?? 50}
            min={0}
            max={100}
            def={50}
            unit="%"
            onChange={(v) => set({ blend: Math.min(100, Math.max(0, v)) }, "blend")}
          />
          <p className="note">{_t("움직임(키프레임·애니메이션·영상)을 프레임 간 혼합해 잔상을 만듭니다.")}</p>
        </>
      )}
    </Section>
  );
}

/** Chroma key (green / blue screen): pick the key colour (eyedropper picks from the screen), strength and shadow. */
function ChromaSection({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip);
  const ch = clip.chroma;
  const set = (patch: Partial<NonNullable<Clip["chroma"]>>, key?: string) =>
    updateClip(clip.id, { chroma: { ...DEFAULT_CHROMA, ...ch, ...patch } }, key ? `${clip.id}-chroma-${key}` : undefined);
  const picking = useStore((s) => s.colorPick?.clipId === clip.id);
  const togglePick = () => useStore.setState({ colorPick: picking ? null : { clipId: clip.id } });
  // leaving the section (or selecting another clip) ends the picking mode
  useEffect(() => () => useStore.setState({ colorPick: null }), []);
  return (
    <Section title={_t("크로마키")} onReset={ch ? () => updateClip(clip.id, { chroma: undefined }) : undefined}>
      <label className="check">
        <input type="checkbox" checked={!!ch?.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {_t("크로마키 사용")}</label>
      {ch?.enabled && (
        <>
          <div className="row">
            <span className="lbl">{_t("색상")}</span>
            <ColorInput value={ch.color} onChange={(v) => set({ color: v }, "color")} />
            <button
              className={`ibtn ${picking ? "active" : ""}`}
              onClick={togglePick}
              data-tip={_t("스포이드: 미리보기에서 키 색상 선택")}
              aria-label={_t("스포이드")}
            >
              <Pipette size={15} strokeWidth={1.8} />
            </button>
          </div>
          <Field label={_t("강도")} value={ch.strength} min={0} max={100} def={30} unit="%" onChange={(v) => set({ strength: v }, "strength")} />
          <Field label={_t("그림자")} value={ch.shadow} min={0} max={100} def={0} unit="%" onChange={(v) => set({ shadow: v }, "shadow")} />
          <Field label={_t("번짐 제거")} value={ch.despill ?? 0} min={0} max={100} def={0} unit="%" onChange={(v) => set({ despill: v }, "despill")} />
          {fxState.chromaBlocked && (
            <p className="note">{_t("이 환경에서는 미리보기에 크로마키가 표시되지 않습니다. 내보내기에는 적용됩니다.")}</p>
          )}
        </>
      )}
    </Section>
  );
}

/** Colour correction (also the whole content of an adjustment layer): basic sliders plus an external LUT. */
function ColorSection({ clip }: { clip: Clip }) {
  const updateColor = useStore((s) => s.updateColor);
  const resetColor = useStore((s) => s.resetColor);
  const updateTransform = useStore((s) => s.updateTransform);
  const notify = useStore((s) => s.notify);
  // keyframed sliders show their value at the playhead
  const k = { ...DEFAULT_COLOR, ...ownColorAt(clip, useClipTime(clip) - clip.start) };
  const set: ColorSetter = (patch, key) => updateColor(clip.id, patch, key ? `${clip.id}-color-${key}` : undefined);

  const extLuts = useExtensions((x) => x.luts);
  const extOff = useSettings((x) => x.extDisabled);
  const folderLuts = enabledLuts(extLuts, extOff);

  const pickLut = async (known?: string) => {
    const picked = known ?? (await open({ multiple: false, filters: [{ name: "LUT", extensions: ["cube", "3dl"] }] }));
    if (!picked || Array.isArray(picked)) return;
    try {
      await loadLut(picked);
    } catch (e) {
      notify(_t("LUT를 불러오지 못했습니다: {0}", e instanceof Error ? e.message : String(e)), "error");
      return;
    }
    set({ lut: { path: picked, name: basename(picked), intensity: clip.color?.lut?.intensity ?? 100 } });
  };

  return (
    <>
      {clip.type === "adjustment" && (
        <Section title={_t("강도")}>
          <Field
            label={_t("불투명도")}
            value={clip.transform.opacity * 100}
            min={0}
            max={100}
            def={100}
            unit="%"
            onChange={(v) => updateTransform(clip.id, { opacity: Math.min(1, Math.max(0, v / 100)) }, `${clip.id}-op`)}
          />
          <p className="note">{_t("이 레이어 아래에 있는 모든 트랙(영상·이미지·텍스트)에 아래 색보정이 적용됩니다.")}</p>
        </Section>
      )}
      <FilterSection clip={clip} />
      <Section title={_t("기본 색보정")} onReset={clip.color || colorAnimated(clip) ? () => resetColor(clip.id) : undefined}>
        {COLOR_FIELDS.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            value={k[f.key] ?? 0}
            min={f.min}
            max={f.max}
            def={0}
            onChange={(v) => set({ [f.key]: v } as Partial<ClipColor>, f.key)}
            kf={{ clip, props: [colorProp(f.key as ColorKfKey)] }}
          />
        ))}
      </Section>
      <WheelsSection clip={clip} set={set} />
      <CurvesSection clip={clip} set={set} />
      <HslSection clip={clip} set={set} />
      <Section title="LUT" onReset={clip.color?.lut ? () => set({ lut: undefined }) : undefined}>
        <div className="row">
          <button className="act-btn" onClick={() => void pickLut()}>
            {_t("LUT 불러오기 (.cube / .3dl)")}</button>
        </div>
        {folderLuts.length > 0 && (
          <div className="row">
            <select
              className="thin"
              value=""
              onChange={(e) => e.target.value && void pickLut(e.target.value)}
              aria-label={_t("확장 폴더의 LUT")}
            >
              <option value="">{_t("확장 폴더의 LUT ({0})", folderLuts.length)}</option>
              {folderLuts.map((l) => (
                <option key={l.path} value={l.path}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {k.lut && (
          <>
            <p className="muted small" title={k.lut.path}>
              {k.lut.name}
            </p>
            <Field
              label={_t("강도")}
              value={k.lut.intensity}
              min={0}
              max={100}
              def={100}
              unit="%"
              onChange={(v) => set({ lut: { ...k.lut!, intensity: Math.min(100, Math.max(0, v)) } }, "lut")}
            />
          </>
        )}
      </Section>
    </>
  );
}

/** The clip's filter: pick one, set how strongly it is laid over the clip's own colour correction. */
function FilterSection({ clip }: { clip: Clip }) {
  const applyFilter = useStore((s) => s.applyFilter);
  const setIntensity = useStore((s) => s.setFilterIntensity);
  const removeFilter = useStore((s) => s.removeFilter);
  const cur = clip.filter;
  const def = cur ? FILTER_BY_ID.get(cur.id) : undefined;
  return (
    <Section title={_t("필터")} onReset={cur ? () => removeFilter(clip.id) : undefined}>
      <div className="row">
        <select
          className="thin"
          value={def ? def.id : ""}
          onChange={(e) => (e.target.value ? applyFilter(e.target.value, clip.id) : removeFilter(clip.id))}
          aria-label={_t("필터")}
        >
          <option value="">{_t("없음")}</option>
          {FILTER_GROUPS.map((g) => (
            <optgroup key={g.id} label={g.label}>
              {FILTERS.filter((f) => f.group === g.id).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      {cur && def && (
        <Field
          label={_t("강도")}
          value={cur.intensity}
          min={0}
          max={100}
          def={100}
          unit="%"
          onChange={(v) => setIntensity(clip.id, v, `${clip.id}-filter`)}
        />
      )}
    </Section>
  );
}

type ColorSetter = (patch: Partial<ClipColor>, key?: string) => void;

/** Colour wheels: shadows / midtones / highlights / offset. Drag the puck for the tint, the slider for the level. */
function WheelsSection({ clip, set }: { clip: Clip; set: ColorSetter }) {
  const wheels = clip.color?.wheels;
  const edit = (range: WheelRange, patch: Partial<ColorWheel>, key?: string) =>
    set({ wheels: { ...wheels, [range]: { ...NEUTRAL_WHEEL, ...wheels?.[range], ...patch } } }, key ? `wheel-${range}` : undefined);
  const dirty = WHEEL_RANGES.some((r) => !isNeutralWheel(wheels?.[r.key]));
  return (
    <Section title={_t("컬러 휠")} onReset={dirty ? () => set({ wheels: undefined }) : undefined}>
      <div className="wheel-grid">
        {WHEEL_RANGES.map((r) => {
          const w = { ...NEUTRAL_WHEEL, ...wheels?.[r.key] };
          return (
            <div key={r.key} className="wheel-cell">
              <span className="wheel-title">{r.label}</span>
              <WheelDisc wheel={w} onChange={(x, y) => edit(r.key, { x, y }, "xy")} onReset={() => edit(r.key, { x: 0, y: 0 })} />
              <input
                type="range"
                className="wheel-lum"
                min={-100}
                max={100}
                value={w.lum}
                title={_t("밝기 {0}", Math.round(w.lum))}
                onChange={(e) => edit(r.key, { lum: Number(e.target.value) }, "lum")}
                onDoubleClick={() => edit(r.key, { lum: 0 })}
              />
            </div>
          );
        })}
      </div>
      <p className="note">{_t("원판을 끌어 색을 더하고, 아래 슬라이더로 밝기를 조절합니다. 더블클릭하면 초기화됩니다.")}</p>
    </Section>
  );
}

function WheelDisc({ wheel, onChange, onReset }: { wheel: ColorWheel; onChange: (x: number, y: number) => void; onReset: () => void }) {
  const dragging = useRef(false);
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    let x = ((e.clientX - r.left) / r.width) * 2 - 1;
    let y = -(((e.clientY - r.top) / r.height) * 2 - 1);
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    onChange(Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000);
  };
  const len = Math.hypot(wheel.x, wheel.y);
  const sx = len > 1 ? wheel.x / len : wheel.x;
  const sy = len > 1 ? wheel.y / len : wheel.y;
  return (
    <div
      className="wheel-disc"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => dragging.current && move(e)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
      onDoubleClick={onReset}
    >
      <span className="wheel-puck" style={{ left: `${(sx + 1) * 50}%`, top: `${(1 - sy) * 50}%` }} />
    </div>
  );
}

const CURVE_BOX = 180;

/** Tone curves: a luma curve (all channels) and one each for R, G and B. Click to add a point, double-click to remove. */
function CurvesSection({ clip, set }: { clip: Clip; set: ColorSetter }) {
  const [ch, setCh] = useState<CurveChannel>("luma");
  const drag = useRef<number | null>(null);
  const curves = clip.color?.curves;
  const pts = curves?.[ch] ?? IDENTITY_CURVE;
  const info = CURVE_CHANNELS.find((c) => c.key === ch)!;
  const dirty = CURVE_CHANNELS.some((c) => !isIdentityCurve(curves?.[c.key]));
  const commit = (next: CurvePoint[] | undefined, key?: string) =>
    set({ curves: { ...curves, [ch]: next } }, key ? `curve-${ch}` : undefined);

  const local = (e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)),
    };
  };
  const near = (p: { x: number; y: number }, at: { x: number; y: number }) =>
    Math.hypot((p.x - at.x) * CURVE_BOX, (p.y - at.y) * CURVE_BOX) < 9;

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const at = local(e);
    let hit = pts.findIndex((p) => near(p, at));
    if (hit < 0) {
      const next = [...pts, at].sort((a, b) => a.x - b.x);
      hit = next.indexOf(at);
      commit(next);
    }
    drag.current = hit;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const i = drag.current;
    if (i == null) return;
    const at = local(e);
    const next = pts.map((p) => ({ ...p }));
    next[i].y = at.y;
    // the end points only slide vertically; the others stay between their neighbours
    if (i > 0 && i < next.length - 1) next[i].x = Math.min(next[i + 1].x - 0.02, Math.max(next[i - 1].x + 0.02, at.x));
    commit(next, "drag");
  };
  const onUp = () => (drag.current = null);
  const onDouble = (e: React.MouseEvent<SVGSVGElement>) => {
    const at = local(e);
    const i = pts.findIndex((p) => near(p, at));
    if (i > 0 && i < pts.length - 1) {
      const next = pts.filter((_, j) => j !== i);
      commit(isIdentityCurve(next) && next.length === 2 ? undefined : next);
    }
  };

  const tab = curveTable(pts);
  const line = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    return `${x * CURVE_BOX},${(1 - tab[Math.round(x * 255)]) * CURVE_BOX}`;
  }).join(" ");
  const S_CURVE: CurvePoint[] = [
    { x: 0, y: 0 },
    { x: 0.25, y: 0.18 },
    { x: 0.75, y: 0.82 },
    { x: 1, y: 1 },
  ];

  return (
    <Section title={_t("커브")} onReset={dirty ? () => set({ curves: undefined }) : undefined}>
      <div className="anim-grid">
        {CURVE_CHANNELS.map((c) => (
          <button key={c.key} className={ch === c.key ? "active" : ""} onClick={() => setCh(c.key)}>
            {c.label}
            {!isIdentityCurve(curves?.[c.key]) ? " •" : ""}
          </button>
        ))}
      </div>
      <svg
        className="curve-svg tone-curve"
        viewBox={`0 0 ${CURVE_BOX} ${CURVE_BOX}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={onDouble}
      >
        {[0.25, 0.5, 0.75].map((v) => (
          <g key={v}>
            <line x1={v * CURVE_BOX} x2={v * CURVE_BOX} y1={0} y2={CURVE_BOX} className="cg-grid" />
            <line x1={0} x2={CURVE_BOX} y1={v * CURVE_BOX} y2={v * CURVE_BOX} className="cg-grid" />
          </g>
        ))}
        <line x1={0} y1={CURVE_BOX} x2={CURVE_BOX} y2={0} className="cg-base" />
        <polyline points={line} className="cg-line" style={{ stroke: info.color }} />
        {pts.map((p, i) => (
          <circle key={i} cx={p.x * CURVE_BOX} cy={(1 - p.y) * CURVE_BOX} r={4.5} className="cg-pt" style={{ stroke: info.color }} />
        ))}
      </svg>
      <div className="row">
        <button className="act-btn" onClick={() => commit(S_CURVE)}>
          {_t("S 커브")}</button>
        <button className="act-btn" disabled={isIdentityCurve(curves?.[ch])} onClick={() => commit(undefined)}>
          {_t("이 채널 초기화")}</button>
      </div>
    </Section>
  );
}

/** HSL: pick one of eight hue bands and shift its hue, saturation and lightness. */
function HslSection({ clip, set }: { clip: Clip; set: ColorSetter }) {
  const [band, setBand] = useState<HslBand>("red");
  const hsl = clip.color?.hsl;
  const cur = { ...NEUTRAL_HSL, ...hsl?.[band] };
  const dirty = HSL_BANDS.some((b) => !isNeutralHsl(hsl?.[b.key]));
  const edit = (patch: Partial<typeof cur>) => set({ hsl: { ...hsl, [band]: { ...cur, ...patch } } }, `hsl-${band}`);
  return (
    <Section title="HSL" onReset={dirty ? () => set({ hsl: undefined }) : undefined}>
      <div className="hsl-bands">
        {HSL_BANDS.map((b) => (
          <button
            key={b.key}
            className={`hsl-chip${band === b.key ? " active" : ""}${isNeutralHsl(hsl?.[b.key]) ? "" : " dirty"}`}
            style={{ background: b.swatch }}
            title={b.label}
            onClick={() => setBand(b.key)}
          />
        ))}
      </div>
      <Field label={_t("색조")} value={cur.h} min={-100} max={100} def={0} onChange={(v) => edit({ h: v })} />
      <Field label={_t("채도")} value={cur.s} min={-100} max={100} def={0} onChange={(v) => edit({ s: v })} />
      <Field label={_t("명도")} value={cur.l} min={-100} max={100} def={0} onChange={(v) => edit({ l: v })} />
    </Section>
  );
}

/** Constant speed 0.1×–100×, pitch keeping, reverse, and the freeze-frame button. */
function SpeedSection({ clip }: { clip: Clip }) {
  const setSpeed = useStore((s) => s.setSpeed);
  const freezeFrame = useStore((s) => s.freezeFrame);
  const frozen = isFreeze(clip);
  const rate = speedOf(clip);
  const sp = clip.speed;
  const key = `${clip.id}-speed`;
  // the slider is logarithmic: 0.1× … 100× over 0 … 1000
  const toSlider = (r: number) => Math.round(((Math.log10(Math.max(0.1, r)) + 1) / 3) * 1000);
  const fromSlider = (v: number) => Math.round(Math.pow(10, (v / 1000) * 3 - 1) * 100) / 100;
  return (
    <Section
      title={_t("속도")}
      onReset={hasSpeed(clip) || sp ? () => setSpeed(clip.id, { rate: 1, reverse: false, keepPitch: true, curve: undefined }) : undefined}
    >
      {frozen ? (
        <p className="note">{_t("정지 프레임입니다. 길이는 클립 가장자리를 끌어서 조절하세요.")}</p>
      ) : (
        <>
          <div className="anim-grid">
            {[0.25, 0.5, 1, 2, 4, 8].map((r) => (
              <button key={r} className={Math.abs(rate - r) < 1e-6 ? "active" : ""} onClick={() => setSpeed(clip.id, { rate: r })}>
                {r}×
              </button>
            ))}
          </div>
          <div className="field">
            <span className="lbl">{_t("배속")}</span>
            <Slider
              value={toSlider(rate)}
              min={0}
              max={1000}
              step={1}
              def={toSlider(1)}
              onChange={(v) => setSpeed(clip.id, { rate: fromSlider(v) }, key)}
            />
            <div className="num">
              <NumberInput value={Number(rate.toFixed(2))} step={0.1} onChange={(v) => setSpeed(clip.id, { rate: v }, key)} />
              <span>×</span>
            </div>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={sp?.keepPitch ?? true}
              onChange={(e) => setSpeed(clip.id, { keepPitch: e.target.checked })}
            />{" "}{_t("피치 유지 (목소리 톤 유지)")}</label>
          <label className="check">
            <input type="checkbox" checked={!!sp?.reverse} onChange={(e) => setSpeed(clip.id, { reverse: e.target.checked })} /> {_t("역재생 (Reverse)")}</label>
          <SpeedCurve clip={clip} />
        </>
      )}
      {clip.type === "video" && (
        <div className="row">
          <button className="act-btn" onClick={freezeFrame} disabled={frozen} title={_t("재생 헤드 위치의 프레임을 3초 동안 정지시켜 끼워 넣습니다")}>
            {_t("현재 프레임 정지 (3초)")}</button>
        </div>
      )}
    </Section>
  );
}

const CURVE_PRESETS: { label: string; pts: SpeedPoint[] }[] = [
  { label: _t("일정"), pts: [] },
  { label: _t("몽타주"), pts: [{ x: 0, v: 2.5 }, { x: 0.3, v: 0.3 }, { x: 0.7, v: 0.3 }, { x: 1, v: 2.5 }] },
  { label: _t("영웅"), pts: [{ x: 0, v: 0.35 }, { x: 0.35, v: 0.35 }, { x: 0.5, v: 3.5 }, { x: 0.65, v: 0.35 }, { x: 1, v: 0.35 }] },
  { label: _t("총알"), pts: [{ x: 0, v: 3 }, { x: 0.35, v: 3 }, { x: 0.5, v: 0.12 }, { x: 0.65, v: 3 }, { x: 1, v: 3 }] },
  { label: _t("점프컷"), pts: [{ x: 0, v: 3 }, { x: 0.2, v: 3 }, { x: 0.26, v: 0.4 }, { x: 0.5, v: 0.4 }, { x: 0.56, v: 3 }, { x: 0.76, v: 3 }, { x: 0.82, v: 0.4 }, { x: 1, v: 0.4 }] },
  { label: _t("플래시 인"), pts: [{ x: 0, v: 0.15 }, { x: 0.6, v: 0.5 }, { x: 1, v: 5 }] },
  { label: _t("플래시 아웃"), pts: [{ x: 0, v: 5 }, { x: 0.4, v: 0.5 }, { x: 1, v: 0.15 }] },
];

const CURVE_W = 240;
const CURVE_H = 110;
const V_MIN = 0.1;
const V_MAX = 10;
const vToY = (v: number) => (1 - (Math.log10(Math.min(V_MAX, Math.max(V_MIN, v))) + 1) / 2) * CURVE_H;
const yToV = (y: number) => Math.pow(10, (1 - Math.min(CURVE_H, Math.max(0, y)) / CURVE_H) * 2 - 1);

/** Speed ramp: a relative-speed graph over the clip (drag points, click to add, double-click a point to remove). */
function SpeedCurve({ clip }: { clip: Clip }) {
  const setSpeed = useStore((s) => s.setSpeed);
  const pts = clip.speed?.curve ?? null;
  const shown = pts ?? [{ x: 0, v: 1 }, { x: 1, v: 1 }];
  const drag = useRef<number | null>(null);
  const key = `${clip.id}-curve`;

  const local = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: ((e.clientY - r.top) / r.height) * CURVE_H };
  };
  const commit = (next: SpeedPoint[], k?: string) => setSpeed(clip.id, { curve: next }, k);

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const { x, y } = local(e);
    // nearest existing point (in pixels)
    const px = (p: SpeedPoint) => Math.hypot((p.x - x) * CURVE_W, vToY(p.v) - y);
    let hit = shown.findIndex((p) => px(p) < 9);
    let next = shown.map((p) => ({ ...p }));
    if (hit < 0) {
      next.push({ x, v: yToV(y) });
      next = next.sort((a, b) => a.x - b.x);
      hit = next.findIndex((p) => p.x === x);
      commit(next);
    }
    drag.current = hit;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const i = drag.current;
    if (i == null) return;
    const { x, y } = local(e);
    const next = shown.map((p) => ({ ...p }));
    next[i].v = yToV(y);
    if (i > 0 && i < next.length - 1) next[i].x = Math.min(next[i + 1].x - 0.02, Math.max(next[i - 1].x + 0.02, x));
    commit(next, key);
  };
  const onUp = () => (drag.current = null);
  const onDouble = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = ((e.clientY - r.top) / r.height) * CURVE_H;
    const i = shown.findIndex((p) => Math.hypot((p.x - x) * CURVE_W, vToY(p.v) - y) < 9);
    if (i > 0 && i < shown.length - 1) commit(shown.filter((_, j) => j !== i));
  };

  const line = shown.map((p) => `${p.x * CURVE_W},${vToY(p.v)}`).join(" ");
  return (
    <div className="speed-curve">
      <div className="anim-grid">
        {CURVE_PRESETS.map((pr) => (
          <button
            key={pr.label}
            className={pr.pts.length === 0 && !pts ? "active" : ""}
            onClick={() => setSpeed(clip.id, { curve: pr.pts.length ? pr.pts : undefined })}
          >
            {pr.label}
          </button>
        ))}
      </div>
      <svg
        className="curve-svg"
        viewBox={`0 0 ${CURVE_W} ${CURVE_H}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={onDouble}
      >
        {[0.1, 1, 10].map((v) => (
          <g key={v}>
            <line x1={0} x2={CURVE_W} y1={vToY(v)} y2={vToY(v)} className={v === 1 ? "cg-base" : "cg-grid"} />
            <text x={3} y={vToY(v) + (v === 10 ? 10 : -3)} className="cg-lbl">
              {v}×
            </text>
          </g>
        ))}
        <polyline points={line} className="cg-line" />
        {shown.map((p, i) => (
          <circle key={i} cx={p.x * CURVE_W} cy={vToY(p.v)} r={4.5} className="cg-pt" />
        ))}
      </svg>
    </div>
  );
}

/** Shape mask on the clip's box: position / size / rotation / feather are keyframable. */
function MaskSection({ clip, project }: { clip: Clip; project: Project }) {
  const updateMask = useStore((s) => s.updateMask);
  const removeMask = useStore((s) => s.removeMask);
  const onCanvas = useStore((s) => s.maskEdit);
  const t = useClipTime(clip);
  const m = maskAt(clip, t - clip.start);
  const kf = (...props: KfProp[]): KfTarget => ({ clip, props });
  const box = clipBox(project, clip);
  const k = (prop: string) => `${clip.id}-mask-${prop}`;
  const sizeMax = Math.round(Math.max(box.w, box.h) * 2);
  const shape = clip.mask?.shape;
  const [lock, setLock] = useState(false);
  const sizable = shape === "circle" || shape === "rect";
  return (
    <Section title={_t("마스크")} onReset={clip.mask ? () => removeMask(clip.id) : undefined}>
      <div className="anim-grid">
        <button className={!clip.mask ? "active" : ""} onClick={() => removeMask(clip.id)}>
          {_t("없음")}</button>
        {MASK_SHAPES.map((sh: MaskShape) => (
          <button key={sh} className={shape === sh ? "active" : ""} onClick={() => updateMask(clip.id, { shape: sh })}>
            {MASK_LABEL[sh]}
          </button>
        ))}
      </div>
      {m && (
        <>
          <label className="check">
            <input type="checkbox" checked={onCanvas} onChange={(e) => useStore.setState({ maskEdit: e.target.checked })} />{_t("화면에서 직접 편집 (핸들)")}</label>
          <XYField
            label={_t("위치")}
            x={Math.round(m.x)}
            y={Math.round(m.y)}
            unit="px"
            def={0}
            onX={(v) => updateMask(clip.id, { x: v }, k("x"))}
            onY={(v) => updateMask(clip.id, { y: v }, k("y"))}
            kf={kf("maskX", "maskY")}
          />
          {sizable && (
            <button
              className={`link-toggle ${lock ? "on" : ""}`}
              onClick={() => setLock(!lock)}
              data-tip={lock ? _t("가로/세로 비율 고정 끄기") : _t("가로/세로 비율 고정")}
              aria-label={_t("비율 고정")}
            >
              {lock ? <Link2 size={13} /> : <Unlink size={13} />}
            </button>
          )}
          {sizable && (
            <Field
              label={_t("가로")}
              value={m.w}
              min={1}
              max={sizeMax}
              step={1}
              unit="px"
              onChange={(v) => {
                const w = Math.max(1, v);
                updateMask(clip.id, lock && m.w > 0 ? { w, h: Math.max(1, Math.round((w * m.h) / m.w)) } : { w }, k("w"));
              }}
              kf={kf("maskW")}
            />
          )}
          {m.shape !== "split" && (
            <Field
              label={m.shape === "mirror" ? _t("폭") : _t("세로")}
              value={m.h}
              min={1}
              max={sizeMax}
              step={1}
              unit="px"
              onChange={(v) => {
                const hh = Math.max(1, v);
                updateMask(clip.id, lock && sizable && m.h > 0 ? { h: hh, w: Math.max(1, Math.round((hh * m.w) / m.h)) } : { h: hh }, k("h"));
              }}
              kf={kf("maskH")}
            />
          )}
          <Field label={_t("회전")} value={m.rotation} min={-360} max={360} def={0} unit="°" onChange={(v) => updateMask(clip.id, { rotation: v }, k("rot"))} kf={kf("maskRot")} />
          <Field label={_t("페더")} value={m.feather} min={0} max={Math.max(300, Math.round(sizeMax / 2))} def={0} unit="px" onChange={(v) => updateMask(clip.id, { feather: Math.max(0, v) }, k("feather"))} kf={kf("maskFeather")} />
          {m.shape === "rect" && (
            <Field label={_t("둥글기")} value={m.round * 100} min={0} max={100} def={0} unit="%" onChange={(v) => updateMask(clip.id, { round: Math.min(1, Math.max(0, v / 100)) }, k("round"))} />
          )}
          <label className="check">
            <input type="checkbox" checked={m.invert} onChange={(e) => updateMask(clip.id, { invert: e.target.checked })} /> {_t("반전 (Invert)")}</label>
        </>
      )}
    </Section>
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
      <Section title={slot === "in" ? _t("등장 (In)") : _t("퇴장 (Out)")} onReset={cur ? () => setEdge(slot, undefined) : undefined}>
        <div className="anim-grid">
          <button className={!cur ? "active" : ""} onClick={() => setEdge(slot, undefined)}>
            {_t("없음")}</button>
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
              label={_t("길이")}
              value={cur.duration}
              min={0.1}
              max={maxEdge}
              step={0.1}
              def={DEFAULT_EDGE_DUR}
              unit={_t("초")}
              onChange={(v) => setEdge(slot, { ...cur, duration: Math.max(0.05, Math.min(clip.duration, v)) }, slot)}
            />
            {eff < cur.duration - 1e-3 && (
              <p className="hint">{_t("등장·퇴장이 클립보다 길어 {0}초로 줄여 재생합니다.", eff.toFixed(2))}</p>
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
      <Section title={_t("콤보 (반복)")} onReset={combo ? () => set({ combo: undefined }) : undefined}>
        <div className="anim-grid">
          <button className={!combo ? "active" : ""} onClick={() => set({ combo: undefined })}>
            {_t("없음")}</button>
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
            label={_t("주기")}
            value={combo.period}
            min={0.2}
            max={10}
            step={0.1}
            def={DEFAULT_COMBO_PERIOD}
            unit={_t("초")}
            onChange={(v) => set({ combo: { ...combo, period: Math.max(0.1, v) } }, "combo")}
          />
        )}
      </Section>
    </>
  );
}

function TransitionInspector({ clip, project }: { clip: Clip; project: Project }) {
  const update = useStore((s) => s.updateTransition);
  const remove = useStore((s) => s.removeTransition);
  const tr = clip.transIn!;
  const prev = prevAdjacent(project, clip);
  const locked = project.tracks.find((t) => t.id === clip.trackId)?.locked;
  const max = prev ? maxTransitionDur(prev, clip) : tr.duration;
  const eff = Math.min(tr.duration, max);
  const name = (c?: Clip) =>
    (c ? (c.type === "text" ? c.text?.text.split("\n")[0] : (c.name ?? getMedia(project, c.mediaId)?.name)) : "") ?? "";
  return (
    <fieldset disabled={locked} className="clip-inspector">
      {locked && <p className="note">{_t("잠긴 트랙의 전환입니다. 트랙 잠금을 해제하면 편집할 수 있습니다.")}</p>}
      <div className="meta">
        <span>{_t("컷 {0}", timecode(clip.start, project.fps))}</span>
        <span>
          {name(prev)} → {name(clip)}
        </span>
      </div>
      {!prev && <p className="hint">{_t("앞 클립이 비활성화되어 지금은 적용되지 않습니다.")}</p>}
      <Section title={_t("길이")} onReset={() => update(clip.id, { duration: Math.min(DEFAULT_TRANSITION_DUR, max) })}>
        <Field
          label={_t("길이")}
          value={tr.duration}
          min={MIN_TRANSITION_DUR}
          max={Math.max(MIN_TRANSITION_DUR, Math.round(max * 10) / 10)}
          step={0.05}
          def={DEFAULT_TRANSITION_DUR}
          unit={_t("초")}
          onChange={(v) => update(clip.id, { duration: Math.max(MIN_TRANSITION_DUR, Math.min(max, v)) }, `${clip.id}-trans-dur`)}
        />
        {eff < tr.duration - 1e-3 && <p className="hint">{_t("클립보다 길어 {0}초로 줄여 재생합니다.", eff.toFixed(2))}</p>}
      </Section>
      <button className="danger-btn" onClick={() => remove(clip.id)}>
        {_t("전환 삭제")}</button>
    </fieldset>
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
    <Section title={_t("기본")} onReset={() => update(clip.id, { volumeDb: 0, fadeIn: 0, fadeOut: 0 })}>
      <Field
        label={_t("볼륨")}
        value={volume}
        min={-60}
        max={20}
        step={0.1}
        def={0}
        unit="dB"
        onChange={(v) => update(clip.id, { volumeDb: v }, k("vol"))}
        kf={{ clip, props: ["volumeDb"] }}
      />
      <Field label={_t("페이드 인")} value={a.fadeIn} min={0} max={maxFade} step={0.1} def={0} unit="s" onChange={(v) => update(clip.id, { fadeIn: v }, k("fi"))} />
      <Field label={_t("페이드 아웃")} value={a.fadeOut} min={0} max={maxFade} step={0.1} def={0} unit="s" onChange={(v) => update(clip.id, { fadeOut: v }, k("fo"))} />
      {a.volumeDb > 0 && <p className="note">{_t("미리보기는 0dB까지만 증폭되며, 내보내기에는 설정값이 그대로 적용됩니다.")}</p>}
      {clip.type === "video" && (
        <button className="wide" onClick={() => detach(clip.id)}>
          {_t("오디오 분리 (별도 트랙으로 추출)")}</button>
      )}
    </Section>
  );
}

function CompoundSection({ clip }: { clip: Clip }) {
  const unpack = useStore((s) => s.breakCompound);
  const select = useStore((s) => s.select);
  const content = clip.compound?.clips ?? [];
  const count = (type: Clip["type"]) => content.filter((c) => c.type === type).length;
  const parts = [
    [_t("동영상"), count("video")],
    [_t("이미지"), count("image")],
    [_t("텍스트"), count("text")],
    [_t("오디오"), count("audio")],
    [_t("조정 레이어"), count("adjustment")],
    [_t("컴파운드"), count("compound")],
  ].filter(([, n]) => (n as number) > 0);
  return (
    <Section title={_t("컴파운드 클립")}>
      <p className="note-plain">
        {parts.map(([label, n]) => `${label} ${n}`).join(" · ") || _t("비어 있음")} {_t("· 원본 길이 {0}", timecode(contentLength(clip), 30))}</p>
      <p className="note-plain">{_t("아래 변형·불투명도·마스크·색보정·애니메이션은 묶인 클립 전체에 한꺼번에 적용됩니다.")}</p>
      <button
        className="wide"
        onClick={() => {
          select(clip.id);
          unpack();
        }}
      >
        {_t("컴파운드 해제 (개별 클립으로 풀기)")}</button>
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
      <Section title={_t("내용")}>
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
          placeholder={_t("Ctrl+Enter로 줄바꿈")}
        />
      </Section>
      <Section title={_t("위치")}>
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
          <button onClick={() => moveTo({ x: 0 })}>{_t("가로 가운데")}</button>
          <button onClick={() => moveTo({ y: 0 })}>{_t("세로 가운데")}</button>
          <button onClick={() => moveTo({ x: 0, y: Math.round(project.height / 2 - project.height * 0.12) })}>{_t("하단 자막 위치")}</button>
        </div>
        <p className="hint">{_t("값을 입력하고 Enter · ↑↓ 1px · Shift+↑↓ 10px · 화면 중앙이 0")}</p>
      </Section>
      <Section title={_t("글꼴")}>
        <div className="row">
          <select value={t.fontFamily} onChange={(e) => update(clip.id, { fontFamily: e.target.value })} style={{ fontFamily: t.fontFamily }}>
            {fontList.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        <Field
          label={_t("크기")}
          value={t.fontSize}
          min={8}
          max={400}
          def={96}
          unit="px"
          onChange={(v) => {
            const size = Math.max(1, v);
            // a sized box fits the text to itself, so the box grows/shrinks with the font size
            const r = size / t.fontSize;
            update(
              clip.id,
              {
                fontSize: size,
                ...(t.boxWidth ? { boxWidth: Math.max(1, Math.round(t.boxWidth * r)) } : {}),
                ...(t.boxHeight ? { boxHeight: Math.max(1, Math.round(t.boxHeight * r)) } : {}),
              },
              k("size"),
            );
          }}
        />
        <div className="row">
          <label className="lbl">{_t("색상")}</label>
          <ColorInput value={t.color} onChange={(v) => update(clip.id, { color: v }, k("color"))} />
          <div className="icon-group">
            <button className={t.bold ? "active" : ""} onClick={() => update(clip.id, { bold: !t.bold })} data-tip={_t("굵게")}>
              <Bold size={15} strokeWidth={2.2} />
            </button>
            <button className={t.italic ? "active" : ""} onClick={() => update(clip.id, { italic: !t.italic })} data-tip={_t("기울임")}>
              <Italic size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
        <div className="row">
          <label className="lbl">{_t("상자")}</label>
          {t.boxWidth || t.boxHeight ? (
            <>
              <span className="muted small grow">
                {t.boxWidth ? _t("폭 {0}px", t.boxWidth) : _t("폭 자동")} · {t.boxHeight ? _t("높이 {0}px", t.boxHeight) : _t("높이 자동")}
              </span>
              <button className="link" onClick={() => update(clip.id, { boxWidth: undefined, boxHeight: undefined })}>
                {_t("자동 크기로")}</button>
            </>
          ) : (
            <span className="muted small">{_t("자동 — 미리보기에서 변 핸들을 끌면 상자 크기에 맞춰 글자 크기가 바뀝니다")}</span>
          )}
        </div>
        <div className="row">
          <label className="lbl">{_t("정렬")}</label>
          <div className="icon-group">
            {ALIGNS.map(({ id, label, Icon }) => (
              <button key={id} className={t.align === id ? "active" : ""} onClick={() => update(clip.id, { align: id })} data-tip={label}>
                <Icon size={16} strokeWidth={1.8} />
              </button>
            ))}
          </div>
        </div>
        <Field
          label={_t("자간")}
          value={t.letterSpacing ?? 0}
          min={-20}
          max={100}
          def={0}
          unit="px"
          onChange={(v) => update(clip.id, { letterSpacing: v }, k("ls"))}
        />
      </Section>
      <Section
        title={_t("곡선 텍스트")}
        onReset={t.curve ? () => update(clip.id, { curve: 0 }) : undefined}
      >
        <Field
          label={_t("곡률")}
          value={t.curve ?? 0}
          min={-100}
          max={100}
          def={0}
          unit="%"
          onChange={(v) => update(clip.id, { curve: Math.min(100, Math.max(-100, v)) }, k("curve"))}
        />
        <div className="anim-grid">
          {(
            [
              [0, _t("평면")],
              [45, _t("아치 ∩")],
              [100, _t("원형 ◯")],
              [-45, _t("스마일 ∪")],
            ] as const
          ).map(([v, label]) => (
            <button key={v} className={(t.curve ?? 0) === v ? "active" : ""} onClick={() => update(clip.id, { curve: v })}>
              {label}
            </button>
          ))}
        </div>
      </Section>
      <Section title={_t("외곽선")}>
        <div className="row">
          <label className="lbl">{_t("색상")}</label>
          <ColorInput value={t.strokeColor} onChange={(v) => update(clip.id, { strokeColor: v }, k("sc"))} />
        </div>
        <Field label={_t("두께")} value={t.strokeWidth} min={0} max={40} def={0} unit="px" onChange={(v) => update(clip.id, { strokeWidth: Math.max(0, v) }, k("sw"))} />
      </Section>
      <Section title={_t("그림자")}>
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={!!t.shadowEnabled}
              onChange={(e) => update(clip.id, { shadowEnabled: e.target.checked })}
            />{" "}{_t("사용")}</label>
          <ColorInput
            value={t.shadowColor ?? "#000000"}
            onChange={(v) => update(clip.id, { shadowColor: v }, k("shc"))}
            disabled={!t.shadowEnabled}
          />
        </div>
        {t.shadowEnabled && (
          <>
            <div className="row">
              <label className="lbl">{_t("방향")}</label>
              <AngleDial value={t.shadowAngle ?? 45} onChange={(v) => update(clip.id, { shadowAngle: v }, k("sha"))} />
              <NumberInput
                className="short"
                value={t.shadowAngle ?? 45}
                onChange={(v) => update(clip.id, { shadowAngle: ((Math.round(v) % 360) + 360) % 360 }, k("sha"))}
              />
              <span className="muted small">°</span>
            </div>
            <Field label={_t("거리")} value={t.shadowDistance ?? 6} min={0} max={80} def={6} unit="px" onChange={(v) => update(clip.id, { shadowDistance: Math.max(0, v) }, k("shd"))} />
            <Field label={_t("흐림")} value={t.shadowBlur ?? 8} min={0} max={60} def={8} unit="px" onChange={(v) => update(clip.id, { shadowBlur: Math.max(0, v) }, k("shb"))} />
            <Field
              label={_t("불투명도")}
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
      <Section title={_t("배경 상자")}>
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={t.bgEnabled} onChange={(e) => update(clip.id, { bgEnabled: e.target.checked })} /> {_t("사용")}</label>
          <ColorInput value={t.bgColor} onChange={(v) => update(clip.id, { bgColor: v }, k("bgc"))} disabled={!t.bgEnabled} />
        </div>
        {t.bgEnabled && (
          <>
            <Field label={_t("투명도")} value={t.bgOpacity * 100} min={0} max={100} def={60} unit="%" onChange={(v) => update(clip.id, { bgOpacity: v / 100 }, k("bgo"))} />
            <Field label={_t("여백")} value={t.bgPadding} min={0} max={120} def={24} unit="px" onChange={(v) => update(clip.id, { bgPadding: Math.max(0, v) }, k("bgp"))} />
            <Field label={_t("둥글기")} value={t.bgRadius} min={0} max={120} def={16} unit="px" onChange={(v) => update(clip.id, { bgRadius: Math.max(0, v) }, k("bgr"))} />
          </>
        )}
      </Section>
      {siblings > 0 && (
        <Section title={_t("일괄 적용")}>
          <button className="wide" onClick={() => applyStyle(clip.id)}>{_t("이 트랙의 텍스트 {0}개에 같은 스타일 적용", siblings)}</button>
          <p className="hint">{_t("글꼴·크기·색·외곽선·배경·그림자와 Y 위치를 복사합니다. 내용은 그대로 둡니다.")}</p>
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
      title={_t("드래그해서 그림자 방향 지정 (Shift: 15° 단위)")}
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
      <Section title={_t("프로젝트 설정")}>
        <div className="row">
          <label className="lbl">{_t("이름")}</label>
          <input
            className="grow"
            value={project.name}
            onChange={(e) => edit((p) => void (p.name = e.target.value), "pname")}
          />
        </div>
        <div className="row">
          <label className="lbl">{_t("화면 비율")}</label>
          <div className="seg">
            {(["16:9", "9:16", "1:1"] as const).map((a) => (
              <button key={a} className={project.aspect === a ? "active" : ""} onClick={() => setAspect(a)}>
                {a}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <label className="lbl">{_t("프레임")}</label>
          <div className="seg">
            {[24, 25, 30, 60].map((f) => (
              <button key={f} className={project.fps === f ? "active" : ""} onClick={() => edit((p) => void (p.fps = f))}>
                {f}
              </button>
            ))}
          </div>
        </div>
        <p className="muted small">{_t("캔버스 {0}×{1} · 미디어 {2}개 · 클립 {3}개", project.width, project.height, project.media.length, project.clips.length)}</p>
      </Section>
      <p className="empty small">{_t("타임라인에서 클립을 선택하면 세부 속성이 여기에 표시됩니다.")}</p>
    </div>
  );
}
