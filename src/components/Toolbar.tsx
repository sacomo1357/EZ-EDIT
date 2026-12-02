import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  AudioLines,
  ChevronDown,
  Crosshair,
  Layers,
  Magnet,
  MousePointer2,
  Redo2,
  Scissors,
  SquareSplitHorizontal,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useStore } from "../store";
import type { Tool } from "../types";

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
  const magnet = useStore((s) => s.magnet);
  const snap = useStore((s) => s.snap);
  const zoom = useStore((s) => s.zoom);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const hasSel = useStore((s) => s.selectedClipId != null);
  const s = useStore.getState();

  return (
    <div className="toolbar">
      <div className="group">
        <ToolPicker />
        <span className="sep" />
        <IconBtn tip="실행 취소  Ctrl+Z" onClick={() => s.undo()} disabled={!canUndo}>
          <Undo2 {...ICON} />
        </IconBtn>
        <IconBtn tip="다시 실행  Ctrl+Y" onClick={() => s.redo()} disabled={!canRedo}>
          <Redo2 {...ICON} />
        </IconBtn>
        <span className="sep" />
        <IconBtn tip="분할  Ctrl+B" onClick={() => s.splitAtPlayhead()}>
          <SquareSplitHorizontal {...ICON} />
        </IconBtn>
        <IconBtn tip="왼쪽 리플 삭제  Q" onClick={() => s.rippleDelete("left")}>
          <ArrowLeftToLine {...ICON} />
        </IconBtn>
        <IconBtn tip="오른쪽 리플 삭제  W" onClick={() => s.rippleDelete("right")}>
          <ArrowRightToLine {...ICON} />
        </IconBtn>
        <IconBtn tip="삭제  Delete" onClick={() => s.deleteSelected()} disabled={!hasSel}>
          <Trash2 {...ICON} />
        </IconBtn>
        <span className="sep" />
        <IconBtn tip="텍스트 추가" onClick={() => s.addText()}>
          <Type {...ICON} />
        </IconBtn>
        <IconBtn tip="오버레이 트랙 추가" onClick={() => s.addTrack("overlay")}>
          <Layers {...ICON} />
        </IconBtn>
        <IconBtn tip="오디오 트랙 추가" onClick={() => s.addTrack("audio")}>
          <AudioLines {...ICON} />
        </IconBtn>
      </div>

      <div className="spacer" />

      <div className="group">
        <IconBtn tip={`메인 트랙 자석 ${magnet ? "켜짐" : "꺼짐"}`} onClick={() => s.toggleMagnet()} active={magnet}>
          <Magnet {...ICON} />
        </IconBtn>
        <IconBtn tip={`자동 스냅 ${snap ? "켜짐" : "꺼짐"}`} onClick={() => s.toggleSnap()} active={snap}>
          <Crosshair {...ICON} />
        </IconBtn>
        <span className="sep" />
        <IconBtn tip="축소  Ctrl+휠" onClick={() => s.setZoom(zoom / 1.4)}>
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
          aria-label="타임라인 확대/축소"
        />
        <IconBtn tip="확대  Ctrl+휠" onClick={() => s.setZoom(zoom * 1.4)}>
          <ZoomIn {...ICON} />
        </IconBtn>
      </div>
    </div>
  );
}

const TOOLS: { id: Tool; label: string; key: string; icon: React.ReactNode }[] = [
  { id: "select", label: "선택", key: "A", icon: <MousePointer2 {...ICON} /> },
  { id: "razor", label: "분할 도구", key: "B", icon: <Scissors {...ICON} /> },
];

/** Select / razor live behind one button with a small dropdown. */
function ToolPicker() {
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
        data-tip={`${cur.label}  ${cur.key}`}
        aria-label={cur.label}
      >
        {cur.icon}
      </button>
      <button className="ibtn caret" onClick={() => setOpen(!open)} aria-label="도구 선택">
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
              <span className="kbd">{t.key}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
