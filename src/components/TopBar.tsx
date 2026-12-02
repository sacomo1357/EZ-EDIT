import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronDown, Copy, FilePlus, FolderOpen, ImagePlus, Minus, Save, SaveAll, Settings, Square, Upload, X } from "lucide-react";
import { useStore } from "../store";
import { inTauri } from "../lib/backend";
import { newProject, openProject, pickAndImportMedia, saveProject } from "../lib/actions";

/** Single-row custom title bar: logo + menu | project name | export + window controls. */
export default function TopBar() {
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const savedAt = useStore((s) => s.lastSavedAt);
  const ffmpeg = useStore((s) => s.ffmpegVersion);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {});
    sync();
    let off: (() => void) | undefined;
    win.onResized(sync).then((u) => (off = u));
    return () => off?.();
  }, []);

  const win = () => getCurrentWindow();

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="tb-left">
        <div className="brand" data-tauri-drag-region>
          <span className="logo" />
          EZ EDIT
        </div>
        <AppMenu />
      </div>

      <div className="tb-center" data-tauri-drag-region>
        <span className="pname" data-tauri-drag-region>
          {name}
        </span>
        <span className="pstate" data-tauri-drag-region>
          {dirty ? "● 저장되지 않음" : savedAt ? `저장됨 ${new Date(savedAt).toLocaleTimeString()}` : ""}
        </span>
      </div>

      <div className="tb-right">
        {ffmpeg === false && (
          <span className="badge danger" title="PATH에 ffmpeg/ffprobe가 있어야 임포트·내보내기가 동작합니다">
            FFmpeg 없음
          </span>
        )}
        <button className="export-btn" onClick={() => useStore.setState({ exportOpen: true })} data-tip="내보내기  Ctrl+E" data-tip-pos="bottom">
          <Upload size={14} strokeWidth={2.2} />
          내보내기
        </button>
        <div className="win-ctrls">
          <button onClick={() => inTauri && win().minimize()} aria-label="최소화">
            <Minus size={15} />
          </button>
          <button onClick={() => inTauri && win().toggleMaximize()} aria-label={maximized ? "이전 크기로" : "최대화"}>
            {maximized ? <Copy size={12} style={{ transform: "scaleX(-1)" }} /> : <Square size={12} />}
          </button>
          <button className="close" onClick={() => inTauri && win().close()} aria-label="닫기">
            <X size={16} />
          </button>
        </div>
      </div>
    </header>
  );
}

function AppMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  const item = (icon: React.ReactNode, label: string, shortcut: string, fn?: () => void) => (
    <button
      disabled={!fn}
      onClick={() => {
        setOpen(false);
        fn?.();
      }}
    >
      {icon}
      <span className="label">{label}</span>
      <span className="kbd">{shortcut}</span>
    </button>
  );

  return (
    <div className="app-menu" ref={ref}>
      <button className={`menu-trigger ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
        메뉴 <ChevronDown size={13} />
      </button>
      {open && (
        <div className="dropdown">
          {item(<FilePlus size={15} />, "새 프로젝트", "", () => newProject())}
          {item(<FolderOpen size={15} />, "열기…", "Ctrl+O", () => openProject())}
          {item(<ImagePlus size={15} />, "미디어 가져오기…", "Ctrl+I", () => pickAndImportMedia())}
          <div className="divider" />
          {item(<Save size={15} />, "저장", "Ctrl+S", () => saveProject())}
          {item(<SaveAll size={15} />, "다른 이름으로 저장…", "Ctrl+Alt+S", () => saveProject(true))}
          <div className="divider" />
          {item(<Settings size={15} />, "환경설정", "준비 중")}
        </div>
      )}
    </div>
  );
}
