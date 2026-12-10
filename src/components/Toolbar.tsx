import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  AudioLines,
  ChevronDown,
  Crosshair,
  Group,
  Layers,
  Ungroup,
  Magnet,
  Mic,
  MousePointer2,
  Redo2,
  Scissors,
  Square,
  SquareSplitHorizontal,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useStore } from "../store";
import type { Tool } from "../types";
import { toggleVoiceover } from "../lib/voiceover";
import { shortcutLabel, useBindingsVersion } from "../lib/shortcuts";
import { shortTime } from "../lib/time";
import { usePlugins } from "../lib/plugins/registry";
import { PluginIcon } from "./PluginView";
import { _t } from "../lib/i18n";

const ICON = { size: 16, strokeWidth: 1.8 };

function IconBtn({
  tip,
  onClick,
  disabled,
  active,
  children,
}: {
  tip: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button className={`ibtn ${active ? "active" : ""}`} onClick={onClick} disabled={disabled} data-tip={tip} aria-label={tip}>
      {children}
    </button>
  );
}

export default function Toolbar() {
  useBindingsVersion();
  const magnet = useStore((s) => s.magnet);
  const snap = useStore((s) => s.snap);
  const zoom = useStore((s) => s.zoom);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const hasSel = useStore((s) => s.selectedClipId != null);
  const compoundSel = useStore((s) => s.project.clips.some((c) => c.type === "compound" && s.selectedIds.includes(c.id)));
  const s = useStore.getState();

  return (
    <div className="toolbar">
      <div className="group">
        <ToolPicker />
        <span className="sep" />
        <IconBtn tip={_t("실행 취소  {0}", shortcutLabel("edit.undo"))} onClick={() => s.undo()} disabled={!canUndo}>
          <Undo2 {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("다시 실행  {0}", shortcutLabel("edit.redo"))} onClick={() => s.redo()} disabled={!canRedo}>
          <Redo2 {...ICON} />
        </IconBtn>
        <span className="sep" />
        <IconBtn tip={_t("분할  {0}", shortcutLabel("clip.split"))} onClick={() => s.splitAtPlayhead()}>
          <SquareSplitHorizontal {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("왼쪽 리플 삭제  {0}", shortcutLabel("clip.rippleLeft"))} onClick={() => s.rippleDelete("left")}>
          <ArrowLeftToLine {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("오른쪽 리플 삭제  {0}", shortcutLabel("clip.rippleRight"))} onClick={() => s.rippleDelete("right")}>
          <ArrowRightToLine {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("삭제  {0}", shortcutLabel("edit.delete"))} onClick={() => s.deleteSelected()} disabled={!hasSel}>
          <Trash2 {...ICON} />
        </IconBtn>
        {compoundSel ? (
          <IconBtn tip={_t("컴파운드 클립 해제  {0}", shortcutLabel("clip.uncompound"))} onClick={() => s.breakCompound()}>
            <Ungroup {...ICON} />
          </IconBtn>
        ) : (
          <IconBtn tip={_t("컴파운드 클립 만들기  {0}", shortcutLabel("clip.compound"))} onClick={() => s.makeCompound()} disabled={!hasSel}>
            <Group {...ICON} />
          </IconBtn>
        )}
        <span className="sep" />
        <IconBtn tip={_t("텍스트 추가")} onClick={() => s.addText()}>
          <Type {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("오버레이 트랙 추가")} onClick={() => s.addTrack("overlay")}>
          <Layers {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("오디오 트랙 추가")} onClick={() => s.addTrack("audio")}>
          <AudioLines {...ICON} />
        </IconBtn>
        <RecordButton />
        <PluginButtons />
      </div>

      <div className="spacer" />

      <div className="group">
        <IconBtn tip={_t("메인 트랙 자석 {0}", magnet ? _t("켜짐") : _t("꺼짐"))} onClick={() => s.toggleMagnet()} active={magnet}>
          <Magnet {...ICON} />
        </IconBtn>
        <IconBtn tip={_t("자동 스냅 {0}", snap ? _t("켜짐") : _t("꺼짐"))} onClick={() => s.toggleSnap()} active={snap}>
          <Crosshair {...ICON} />
        </IconBtn>
        <span className="sep" />
        <IconBtn tip={_t("축소  Ctrl+휠")} onClick={() => s.setZoom(zoom / 1.4)}>
          <ZoomOut {...ICON} />
        </IconBtn>
        <input
          className="zoom-slider"
          type="range"
          min={Math.log(4)}
          max={Math.log(600)}
          step={0.01}
          value={Math.log(zoom)}
          onChange={(e) => s.setZoom(Math.exp(Number(e.target.value)))}
          aria-label={_t("타임라인 확대/축소")}
        />
        <IconBtn tip={_t("확대  Ctrl+휠")} onClick={() => s.setZoom(zoom * 1.4)}>
          <ZoomIn {...ICON} />
        </IconBtn>
      </div>
    </div>
  );
}

/** Buttons contributed by plugins (api.ui.addToolbarButton). */
function PluginButtons() {
  const items = usePlugins((s) => s.toolbar);
  // active / disabled are plugin callbacks that may read the editor state: re-evaluate when the project or selection moves
  useStore((s) => s.project);
  useStore((s) => s.selectedIds);
  if (!items.length) return null;
  return (
    <>
      <span className="sep" />
      {items.map((b) => (
        <IconBtn
          key={`${b.pluginId}:${b.id}`}
          tip={b.title}
          onClick={b.onClick}
          active={b.active?.()}
          disabled={b.disabled?.()}
        >
          <PluginIcon icon={b.icon} size={16} />
        </IconBtn>
      ))}
    </>
  );
}

/** Voice-over: records the microphone at the playhead onto a new audio clip; shows the elapsed time while recording. */
function RecordButton() {
  const recording = useStore((s) => s.recording);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [recording]);
  const secs = recording ? (Date.now() - recording.startedAt) / 1000 : 0;
  return (
    <button
      className={`ibtn rec ${recording ? "recording" : ""}`}
      onClick={() => toggleVoiceover()}
      data-tip={recording ? _t("녹음 중지 — 오디오 트랙에 추가") : _t("보이스오버 녹음 (재생 헤드 위치에서 시작)")}
      aria-label={_t("보이스오버 녹음")}
    >
      {recording ? <Square size={13} fill="currentColor" strokeWidth={0} /> : <Mic {...ICON} />}
      {recording && <span className="rec-time">{shortTime(secs)}</span>}
    </button>
  );
}

const TOOLS: { id: Tool; label: string; key: string; icon: React.ReactNode }[] = [
  { id: "select", label: _t("선택"), key: "A", icon: <MousePointer2 {...ICON} /> },
  { id: "razor", label: _t("분할 도구"), key: "B", icon: <Scissors {...ICON} /> },
];

/** Select / razor live behind one button with a small dropdown. */
function ToolPicker() {
  useBindingsVersion();
  const tool = useStore((s) => s.tool);
  const setTool = useStore((s) => s.setTool);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cur = TOOLS.find((t) => t.id === tool)!;

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <div className="tool-picker" ref={ref}>
      <button
        className={`ibtn ${tool === "razor" ? "active" : ""}`}
        onClick={() => setTool(tool === "select" ? "razor" : "select")}
        data-tip={`${cur.label}  ${shortcutLabel(`tool.${cur.id}`)}`}
        aria-label={cur.label}
      >
        {cur.icon}
      </button>
      <button className="ibtn caret" onClick={() => setOpen(!open)} aria-label={_t("도구 선택")}>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="dropdown">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={t.id === tool ? "current" : ""}
              onClick={() => {
                setTool(t.id);
                setOpen(false);
              }}
            >
              {t.icon}
              <span className="label">{t.label}</span>
              <span className="kbd">{shortcutLabel(`tool.${t.id}`)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
