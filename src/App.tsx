import { useEffect } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "./store";
import { backend, extOf, inTauri } from "./lib/backend";
import { autosave, confirmDiscard, createFromHome, importPaths, openFromHome, openProject, refreshFfmpegStatus } from "./lib/actions";
import { useLibrary } from "./lib/library";
import { settings, startSettingsEffects, syncBackend, useSettings } from "./lib/settings";
import { scanExtensions } from "./lib/extensions";
import { checkForUpdate } from "./lib/update";
import { startPluginHost } from "./lib/plugins/host";
import PluginDialogs from "./components/PluginView";
import Home from "./components/Home";
import { useShortcuts } from "./hooks/useShortcuts";
import { useMediaDrag } from "./hooks/useMediaDrag";
import TopBar from "./components/TopBar";
import MediaPanel from "./components/MediaPanel";
import Player from "./components/Player";
import Inspector from "./components/Inspector";
import Toolbar from "./components/Toolbar";
import Timeline from "./components/Timeline";
import ExportDialog from "./components/ExportDialog";
import PasteAttrsDialog from "./components/PasteAttrsDialog";
import PreferencesDialog from "./components/PreferencesDialog";
import SubtitleImportDialog from "./components/SubtitleImportDialog";
import Toast from "./components/Toast";
import { GraphEditor } from "./components/Keyframes";
import { TRANSITION_LABEL } from "./lib/transitions";
import { FILTER_BY_ID } from "./lib/filters";
import { _t } from "./lib/i18n";

/** The "when the program starts" preference runs once per launch. */
let startupHandled = false;

async function runStartupAction() {
  if (startupHandled) return;
  startupHandled = true;
  const mode = settings().startup;
  if (mode === "new") void createFromHome(settings().newAspect, null);
  else if (mode === "last") {
    const last = [...useLibrary.getState().projects].sort((a, b) => b.touchedAt - a.touchedAt)[0];
    if (last && (await backend.pathExists(last.path).catch(() => false))) void openFromHome(last.path);
  }
}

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
    // the cache / ffmpeg paths from Preferences must reach the backend before it is used
    syncBackend()
      .then(() => {
        void refreshFfmpegStatus();
        return backend.checkFfmpeg();
      })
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

  // preferences: look (accent, UI scale), backend folders / ffmpeg path, extension scan, startup action, update check, error log
  useEffect(() => {
    const stop = startSettingsEffects();
    void scanExtensions();
    void startPluginHost();
    void runStartupAction();
    const timer = setTimeout(() => void checkForUpdate(), 4000);
    const log = (kind: string, msg: string) => {
      if (inTauri) backend.appendLog(`${new Date().toISOString()} [${kind}] ${msg}`).catch(() => {});
    };
    const onError = (e: ErrorEvent) => log("error", `${e.message}${e.error?.stack ? `
${e.error.stack}` : ""}`);
    const onReject = (e: PromiseRejectionEvent) => log("unhandled", String(e.reason?.stack ?? e.reason));
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onReject);
    return () => {
      stop();
      clearTimeout(timer);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onReject);
    };
  }, []);

  // keep the cache inside the size / age limits chosen in Preferences
  const cacheMaxGB = useSettings((s) => s.cacheMaxGB);
  const cacheMaxDays = useSettings((s) => s.cacheMaxDays);
  useEffect(() => {
    if (inTauri && (cacheMaxGB > 0 || cacheMaxDays > 0)) backend.pruneCache(cacheMaxGB, cacheMaxDays, false).catch(() => {});
  }, [cacheMaxGB, cacheMaxDays]);

  // OS file drag & drop
  useEffect(() => {
    if (!inTauri) return;
    let off: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type !== "drop" || !e.payload.paths.length) return;
        const paths = e.payload.paths;
        if (useStore.getState().view === "editor") return void importPaths(paths);
        // start screen: a project file opens; media starts a new project with it
        const proj = paths.find((p) => extOf(p) === "ezproj");
        if (proj) void openProject(proj);
        else
          void createFromHome(useStore.getState().project.aspect, null).then((ok) => {
            if (ok) importPaths(paths);
          });
      })
      .then((u) => (off = u));
    return () => off?.();
  }, []);

  // autosave (Preferences: on/off and interval)
  const autosaveOn = useSettings((s) => s.autosaveOn);
  const autosaveMin = useSettings((s) => s.autosaveMin);
  useEffect(() => {
    if (!autosaveOn) return;
    const id = setInterval(autosave, Math.max(1, autosaveMin) * 60_000);
    return () => clearInterval(id);
  }, [autosaveOn, autosaveMin]);

  // window title + close guard
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const view = useStore((s) => s.view);
  useEffect(() => {
    if (!inTauri) return;
    getCurrentWindow()
      .setTitle(view === "home" ? "EZ EDIT" : `EZ EDIT — ${name}${dirty ? " •" : ""}`)
      .catch(() => {});
  }, [name, dirty, view]);
  useEffect(() => {
    if (!inTauri) return;
    let off: (() => void) | undefined;
    let disposed = false;
    const win = getCurrentWindow();
    win
      .onCloseRequested(async (e) => {
        // tell the backend the page is alive; otherwise a second close click force-closes the window
        invoke("close_ack").catch(() => {});
        if (useStore.getState().dirty) {
          e.preventDefault();
          if (await confirmDiscard()) await win.destroy();
        }
      })
      .then((u) => {
        // StrictMode / hot reload can dispose before registration finishes: don't leak a second listener
        if (disposed) u();
        else off = u;
      });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  if (view === "home")
    return (
      <div className="app">
        <TopBar />
        <Home />
        <PreferencesDialog />
        <PluginDialogs />
        <Toast />
      </div>
    );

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
      <PasteAttrsDialog />
      <SubtitleImportDialog />
      <PreferencesDialog />
      <GraphEditor />
      <PluginDialogs />
      <Toast />
      <MediaDragGhost />
    </div>
  );
}

function MediaDragGhost() {
  const drag = useStore((s) => s.mediaDrag);
  const media = useStore((s) => s.project.media.find((m) => m.id === drag?.mediaId));
  const filter = drag?.filter ? FILTER_BY_ID.get(drag.filter) : undefined;
  const label = filter
    ? _t("필터 · {0}", filter.name)
    : drag?.transition
      ? _t("전환 · {0}", TRANSITION_LABEL[drag.transition])
      : media?.name;
  if (!drag || !label) return null;
  return (
    <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
      {label}
    </div>
  );
}
