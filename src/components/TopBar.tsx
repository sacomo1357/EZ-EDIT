import { Fragment, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowUpCircle, ChevronDown, Copy, FilePlus, FolderOpen, House, ImagePlus, Minus, Puzzle, Save, SaveAll, Settings, Square, Upload, X } from "lucide-react";
import { useStore } from "../store";
import { usePlugins } from "../lib/plugins/registry";
import { backend, inTauri } from "../lib/backend";
import { useUpdate } from "../lib/update";
import { shortcutLabel, useBindingsVersion } from "../lib/shortcuts";
import { goHome, newProject, openProject, pickAndImportMedia, saveProject } from "../lib/actions";
import { _t } from "../lib/i18n";

/** Single-row custom title bar: logo + menu | project name | export + window controls. */
export default function TopBar() {
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const savedAt = useStore((s) => s.lastSavedAt);
  const ffmpeg = useStore((s) => s.ffmpegVersion);
  // ffmpeg runs but ffprobe does not: importing media would fail
  const probeMissing = useStore((s) => !!s.ffmpegStatus && !s.ffmpegStatus.ffprobe.version);
  const home = useStore((s) => s.view === "home");
  const update = useUpdate((u) => u.status);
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
      <div className="tb-left" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="logo" data-tauri-drag-region />
          EZ EDIT
        </div>
        {!home && <AppMenu />}
      </div>

      <div className="tb-center" data-tauri-drag-region>
        {!home && (
          <>
            <span className="pname" data-tauri-drag-region>
              {name}
            </span>
            <span className="pstate" data-tauri-drag-region>
              {dirty ? _t("● 저장되지 않음") : savedAt ? _t("저장됨 {0}", new Date(savedAt).toLocaleTimeString()) : ""}
            </span>
          </>
        )}
      </div>

      <div className="tb-right" data-tauri-drag-region>
        {(ffmpeg === false || probeMissing) && (
          <span className="badge danger" title={_t("내장 FFmpeg/FFprobe를 찾을 수 없습니다. 환경설정에서 경로를 확인하세요")}>
            {ffmpeg === false ? _t("FFmpeg 없음") : _t("FFprobe 없음")}</span>
        )}
        {update.state === "available" && (
          <button
            className="update-chip"
            data-tip={_t("새 버전 {0}이(가) 있습니다 — 클릭하면 다운로드 페이지가 열립니다", update.version)}
            data-tip-pos="bottom"
            onClick={() => void backend.openTarget(update.url).catch(() => useStore.setState({ prefsOpen: true, prefsTab: "program" }))}
          >
            <ArrowUpCircle size={14} />{_t("업데이트 {0}", update.version)}</button>
        )}
        <button
          className="tb-icon"
          onClick={() => useStore.setState({ prefsOpen: true })}
          data-tip={_t("환경설정  {0}", shortcutLabel("app.prefs"))}
          data-tip-pos="bottom"
          aria-label={_t("환경설정")}
        >
          <Settings size={15} />
        </button>
        {!home && <button className="export-btn" onClick={() => useStore.setState({ exportOpen: true })} data-tip={_t("내보내기  {0}", shortcutLabel("file.export"))} data-tip-pos="bottom">
          <Upload size={14} strokeWidth={2.2} />{_t("내보내기")}</button>}
        <div className="win-ctrls">
          <button onClick={() => inTauri && win().minimize()} aria-label={_t("최소화")}>
            <Minus size={15} />
          </button>
          <button onClick={() => inTauri && win().toggleMaximize()} aria-label={maximized ? _t("이전 크기로") : _t("최대화")}>
            {maximized ? <Copy size={12} style={{ transform: "scaleX(-1)" }} /> : <Square size={12} />}
          </button>
          <button className="close" onClick={() => inTauri && win().close()} aria-label={_t("닫기")}>
            <X size={16} />
          </button>
        </div>
      </div>
    </header>
  );
}

function AppMenu() {
  useBindingsVersion();
  const pluginItems = usePlugins((s) => s.menu);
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
        {_t("메뉴")} <ChevronDown size={13} />
      </button>
      {open && (
        <div className="dropdown">
          {item(<House size={15} />, _t("홈 (프로젝트 목록)"), "", goHome)}
          <div className="divider" />
          {item(<FilePlus size={15} />, _t("새 프로젝트"), "", () => newProject())}
          {item(<FolderOpen size={15} />, _t("열기…"), shortcutLabel("file.open"), () => openProject())}
          {item(<ImagePlus size={15} />, _t("미디어 가져오기…"), shortcutLabel("file.import"), () => pickAndImportMedia())}
          <div className="divider" />
          {item(<Save size={15} />, _t("저장"), shortcutLabel("file.save"), () => saveProject())}
          {item(<SaveAll size={15} />, _t("다른 이름으로 저장…"), shortcutLabel("file.saveAs"), () => saveProject(true))}
          {pluginItems.length > 0 && (
            <>
              <div className="divider" />
              {pluginItems.map((p) => (
                <Fragment key={`${p.pluginId}:${p.id}`}>{item(<Puzzle size={15} />, p.label, p.shortcut ?? "", p.onClick)}</Fragment>
              ))}
            </>
          )}
          <div className="divider" />
          {item(<Settings size={15} />, _t("환경설정…"), shortcutLabel("app.prefs"), () => useStore.setState({ prefsOpen: true }))}
        </div>
      )}
    </div>
  );
}
