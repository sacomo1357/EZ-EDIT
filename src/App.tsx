import { useEffect } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "./store";
import { backend, inTauri } from "./lib/backend";
import { autosave, confirmDiscard, importPaths } from "./lib/actions";
import { useShortcuts } from "./hooks/useShortcuts";
import { useMediaDrag } from "./hooks/useMediaDrag";
import TopBar from "./components/TopBar";
import MediaPanel from "./components/MediaPanel";
import Player from "./components/Player";
import Inspector from "./components/Inspector";
import Toolbar from "./components/Toolbar";
import Timeline from "./components/Timeline";
import ExportDialog from "./components/ExportDialog";
import Toast from "./components/Toast";
import { GraphEditor } from "./components/Keyframes";

const AUTOSAVE_MS = 60_000;

export default function App() {
  useShortcuts();
  useMediaDrag();

  // startup: fonts + ffmpeg check
  useEffect(() => {
    if (!inTauri) {
      useStore.setState({ ffmpegVersion: false });
      return;
    }
    backend
      .listFonts()
      .then((fonts) => useStore.setState({ fonts }))
      .catch(() => {});
    backend
      .checkFfmpeg()
      .then((v) => {
        useStore.setState({ ffmpegVersion: v });
        // probe GPU encoders in the background (takes a second or two)
        backend
          .detectHwEncoders()
          .then((hwEncoders) => useStore.setState({ hwEncoders }))
          .catch(() => useStore.setState({ hwEncoders: [] }));
      })
      .catch(() => useStore.setState({ ffmpegVersion: false, hwEncoders: [] }));
  }, []);

  // OS file drag & drop
  useEffect(() => {
    if (!inTauri) return;
    let off: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === "drop" && e.payload.paths.length) importPaths(e.payload.paths);
      })
      .then((u) => (off = u));
    return () => off?.();
  }, []);

  // autosave
  useEffect(() => {
    const id = setInterval(autosave, AUTOSAVE_MS);
    return () => clearInterval(id);
  }, []);

  // window title + close guard
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  useEffect(() => {
    if (!inTauri) return;
    getCurrentWindow()
      .setTitle(`EZ EDIT — ${name}${dirty ? " •" : ""}`)
      .catch(() => {});
  }, [name, dirty]);
  useEffect(() => {
    if (!inTauri) return;
    let off: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .onCloseRequested(async (e) => {
        if (useStore.getState().dirty) {
          e.preventDefault();
          if (await confirmDiscard()) await win.destroy();
        }
      })
      .then((u) => (off = u));
    return () => off?.();
  }, []);

  return (
    <div className="app">
      <TopBar />
      <PanelGroup direction="vertical" autoSaveId="ez-layout-v2" className="workspace">
        <Panel defaultSize={58} minSize={28}>
          <PanelGroup direction="horizontal" autoSaveId="ez-layout-h2">
            <Panel defaultSize={22} minSize={14} className="card">
              <MediaPanel />
            </Panel>
            <PanelResizeHandle className="gutter gutter-h" />
            <Panel defaultSize={52} minSize={28} className="card">
              <Player />
            </Panel>
            <PanelResizeHandle className="gutter gutter-h" />
            <Panel defaultSize={26} minSize={16} className="card">
              <Inspector />
            </Panel>
          </PanelGroup>
        </Panel>
        <PanelResizeHandle className="gutter gutter-v" />
        <Panel defaultSize={42} minSize={22} className="card timeline-panel">
          <Toolbar />
          <Timeline />
        </Panel>
      </PanelGroup>
      <ExportDialog />
      <GraphEditor />
      <Toast />
      <MediaDragGhost />
    </div>
  );
}

function MediaDragGhost() {
  const drag = useStore((s) => s.mediaDrag);
  const media = useStore((s) => s.project.media.find((m) => m.id === drag?.mediaId));
  if (!drag || !media) return null;
  return (
    <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
      {media.name}
    </div>
  );
}
