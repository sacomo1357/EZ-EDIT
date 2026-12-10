import { useSyncExternalStore } from "react";
import { useStore } from "../store";
import type { Store } from "../store";
import { openProject, pickAndImportMedia, saveProject } from "./actions";
import { projectDuration } from "./project";
import { toggleFullscreen } from "../components/Player";
import { toggleVoiceover } from "./voiceover";
import type { PreviewZoom } from "../types";
import { _t } from "./i18n";

/**
 * Keyboard commands and their (user-editable) key bindings.
 * A combo is written `Ctrl+Alt+Shift+<KeyboardEvent.code>` (modifiers in that order), e.g. "Ctrl+Shift+KeyB".
 * `code` is used instead of `key` so shortcuts work on any layout / IME state.
 */
export interface Command {
  id: string;
  label: string;
  group: string;
  /** default combos */
  keys: string[];
  /** works while typing in a text field and while a dialog is open */
  global?: boolean;
  /** not shown in the editor (placeholders for features that do not exist yet) */
  hidden?: boolean;
  run: (s: Store, e: KeyboardEvent) => void;
}

const PREVIEW_STEPS: PreviewZoom[] = [0.5, "fit", 1];
const later = (what: string) => (s: Store) => s.notify(_t("{0}은(는) 아직 지원되지 않습니다", what));
const previewStep = (dir: 1 | -1) => (s: Store) => {
  const i = PREVIEW_STEPS.indexOf(s.previewZoom);
  s.setPreviewZoom(PREVIEW_STEPS[Math.max(0, Math.min(PREVIEW_STEPS.length - 1, i + dir))]);
};

export const COMMANDS: Command[] = [
  // ---- file / app ----
  { id: "file.save", label: _t("저장"), group: _t("파일"), keys: ["Ctrl+KeyS"], global: true, run: () => void saveProject(false) },
  { id: "file.saveAs", label: _t("다른 이름으로 저장"), group: _t("파일"), keys: ["Ctrl+Alt+KeyS"], global: true, run: () => void saveProject(true) },
  { id: "file.open", label: _t("프로젝트 열기"), group: _t("파일"), keys: ["Ctrl+KeyO"], global: true, run: () => void openProject() },
  { id: "file.import", label: _t("미디어 가져오기"), group: _t("파일"), keys: ["Ctrl+KeyI"], global: true, run: () => void pickAndImportMedia() },
  { id: "file.export", label: _t("내보내기"), group: _t("파일"), keys: ["Ctrl+KeyE"], global: true, run: () => useStore.setState({ exportOpen: true }) },
  { id: "app.prefs", label: _t("환경설정"), group: _t("파일"), keys: ["Ctrl+Alt+Comma"], global: true, run: () => useStore.setState({ prefsOpen: true }) },
  { id: "view.fullscreen", label: _t("전체 화면"), group: _t("파일"), keys: ["Ctrl+Shift+KeyF"], global: true, run: () => void toggleFullscreen() },

  // ---- playback / navigation ----
  { id: "play.toggle", label: _t("재생 / 일시정지"), group: _t("재생·이동"), keys: ["Space"], run: (s) => s.togglePlay() },
  { id: "play.back", label: _t("뒤로 재생 (J)"), group: _t("재생·이동"), keys: ["KeyJ"], run: (s) => s.shuttle(-1) },
  { id: "play.stop", label: _t("정지 (K)"), group: _t("재생·이동"), keys: ["KeyK"], run: (s) => s.shuttle(0) },
  { id: "play.forward", label: _t("앞으로 재생 / 배속 (L)"), group: _t("재생·이동"), keys: ["KeyL"], run: (s) => s.shuttle(1) },
  { id: "nav.framePrev", label: _t("이전 프레임"), group: _t("재생·이동"), keys: ["ArrowLeft"], run: (s) => s.stepFrames(-1) },
  { id: "nav.frameNext", label: _t("다음 프레임"), group: _t("재생·이동"), keys: ["ArrowRight"], run: (s) => s.stepFrames(1) },
  { id: "nav.frame10Prev", label: _t("10프레임 뒤로"), group: _t("재생·이동"), keys: ["Shift+ArrowLeft"], run: (s) => s.stepFrames(-10) },
  { id: "nav.frame10Next", label: _t("10프레임 앞으로"), group: _t("재생·이동"), keys: ["Shift+ArrowRight"], run: (s) => s.stepFrames(10) },
  { id: "nav.cutPrev", label: _t("이전 편집점"), group: _t("재생·이동"), keys: ["ArrowUp"], run: (s) => s.gotoCut(-1) },
  { id: "nav.cutNext", label: _t("다음 편집점"), group: _t("재생·이동"), keys: ["ArrowDown"], run: (s) => s.gotoCut(1) },
  { id: "nav.start", label: _t("처음으로"), group: _t("재생·이동"), keys: ["Home"], run: (s) => s.setPlayhead(0) },
  { id: "nav.end", label: _t("끝으로"), group: _t("재생·이동"), keys: ["End"], run: (s) => s.setPlayhead(projectDuration(s.project)) },
  { id: "marker.add", label: _t("마커 추가"), group: _t("재생·이동"), keys: ["KeyM"], run: (s) => s.addMarker() },
  { id: "marker.next", label: _t("다음 마커"), group: _t("재생·이동"), keys: ["Shift+KeyM"], run: (s) => s.gotoMarker(1) },
  { id: "marker.prev", label: _t("이전 마커"), group: _t("재생·이동"), keys: ["Alt+Shift+KeyM"], run: (s) => s.gotoMarker(-1) },
  { id: "range.in", label: _t("시작 지점 (In)"), group: _t("재생·이동"), keys: ["KeyI"], run: (s) => s.setInPoint() },
  { id: "range.out", label: _t("종료 지점 (Out)"), group: _t("재생·이동"), keys: ["KeyO"], run: (s) => s.setOutPoint() },
  { id: "range.fromSelection", label: _t("선택한 클립으로 구간 지정"), group: _t("재생·이동"), keys: ["Shift+KeyX"], run: (s) => s.rangeFromSelection() },
  { id: "range.clear", label: _t("구간 지정 해제"), group: _t("재생·이동"), keys: ["Alt+KeyX"], run: (s) => s.clearRange() },

  // ---- editing ----
  { id: "edit.undo", label: _t("실행 취소"), group: _t("편집"), keys: ["Ctrl+KeyZ"], run: (s) => s.undo() },
  { id: "edit.redo", label: _t("다시 실행"), group: _t("편집"), keys: ["Ctrl+Shift+KeyZ", "Ctrl+KeyY"], run: (s) => s.redo() },
  { id: "edit.copy", label: _t("복사"), group: _t("편집"), keys: ["Ctrl+KeyC"], run: (s) => s.copySelection() },
  { id: "edit.cut", label: _t("잘라내기"), group: _t("편집"), keys: ["Ctrl+KeyX"], run: (s) => s.cutSelection() },
  { id: "edit.paste", label: _t("붙여넣기"), group: _t("편집"), keys: ["Ctrl+KeyV"], run: (s) => s.paste() },
  { id: "edit.copyAttrs", label: _t("속성 복사"), group: _t("편집"), keys: ["Ctrl+Alt+KeyC"], run: (s) => s.copyAttrs() },
  { id: "edit.pasteAttrs", label: _t("속성 붙여넣기"), group: _t("편집"), keys: ["Ctrl+Alt+KeyV"], run: (s) => s.openPasteAttrs() },
  { id: "edit.selectAll", label: _t("모두 선택"), group: _t("편집"), keys: ["Ctrl+KeyA"], run: (s) => s.selectAll() },
  { id: "edit.deselect", label: _t("선택 해제"), group: _t("편집"), keys: ["Escape"], run: (s) => void (!document.fullscreenElement && s.select(null)) },
  { id: "edit.delete", label: _t("삭제"), group: _t("편집"), keys: ["Delete", "Backspace"], run: (s) => s.deleteSelected() },
  { id: "clip.split", label: _t("재생 헤드에서 분할"), group: _t("편집"), keys: ["Ctrl+KeyB"], run: (s) => s.splitAtPlayhead() },
  { id: "clip.splitAll", label: _t("모든 트랙 분할"), group: _t("편집"), keys: ["Ctrl+Shift+KeyB"], run: (s) => s.splitAllAtPlayhead() },
  { id: "clip.rippleLeft", label: _t("왼쪽 리플 삭제"), group: _t("편집"), keys: ["KeyQ"], run: (s) => s.rippleDelete("left") },
  { id: "clip.rippleRight", label: _t("오른쪽 리플 삭제"), group: _t("편집"), keys: ["KeyW"], run: (s) => s.rippleDelete("right") },
  { id: "clip.selectLeft", label: _t("재생 헤드 왼쪽 클립 모두 선택"), group: _t("편집"), keys: ["BracketLeft"], run: (s) => s.selectSide("left") },
  { id: "clip.selectRight", label: _t("재생 헤드 오른쪽 클립 모두 선택"), group: _t("편집"), keys: ["BracketRight"], run: (s) => s.selectSide("right") },
  { id: "clip.toggleEnabled", label: _t("클립 활성화 / 비활성화"), group: _t("편집"), keys: ["KeyV"], run: (s) => s.toggleClipsEnabled() },
  { id: "clip.freeze", label: _t("동결 프레임"), group: _t("편집"), keys: ["Alt+KeyF"], run: (s) => s.freezeFrame() },
  { id: "clip.compound", label: _t("컴파운드 클립 만들기"), group: _t("편집"), keys: ["Alt+KeyG"], run: (s) => s.makeCompound() },
  { id: "clip.uncompound", label: _t("컴파운드 클립 해제"), group: _t("편집"), keys: ["Alt+Shift+KeyG"], run: (s) => s.breakCompound() },
  { id: "audio.detach", label: _t("오디오 분리 / 복원"), group: _t("편집"), keys: ["Ctrl+Shift+KeyS"], run: (s) => s.toggleDetachAudio() },
  { id: "audio.volUp", label: _t("볼륨 +0.1dB"), group: _t("편집"), keys: ["Ctrl+Period"], run: (s) => s.nudgeVolume(0.1) },
  { id: "audio.volDown", label: _t("볼륨 −0.1dB"), group: _t("편집"), keys: ["Ctrl+Comma"], run: (s) => s.nudgeVolume(-0.1) },
  { id: "audio.record", label: _t("보이스오버 녹음 시작 / 중지"), group: _t("편집"), keys: ["Alt+KeyR"], run: () => void toggleVoiceover() },

  // ---- tools / view ----
  { id: "tool.select", label: _t("선택 도구"), group: _t("도구·보기"), keys: ["KeyA"], run: (s) => s.setTool("select") },
  { id: "tool.razor", label: _t("분할 도구"), group: _t("도구·보기"), keys: ["KeyB"], run: (s) => s.setTool("razor") },
  { id: "toggle.magnet", label: _t("메인 트랙 자석"), group: _t("도구·보기"), keys: ["KeyP"], run: (s) => s.toggleMagnet() },
  { id: "toggle.snap", label: _t("자동 스냅"), group: _t("도구·보기"), keys: ["KeyN"], run: (s) => s.toggleSnap() },
  { id: "toggle.hoverScrub", label: _t("마우스 올려 미리보기"), group: _t("도구·보기"), keys: ["KeyS"], run: (s) => s.toggleHoverScrub() },
  { id: "view.zoomIn", label: _t("타임라인 확대"), group: _t("도구·보기"), keys: ["Ctrl+Equal", "Ctrl+NumpadAdd"], run: (s) => s.setZoom(s.zoom * 1.25) },
  { id: "view.zoomOut", label: _t("타임라인 축소"), group: _t("도구·보기"), keys: ["Ctrl+Minus", "Ctrl+NumpadSubtract"], run: (s) => s.setZoom(s.zoom / 1.25) },
  { id: "view.fitTimeline", label: _t("타임라인 전체 보기"), group: _t("도구·보기"), keys: ["Shift+KeyZ"], run: (s) => s.fitTimeline() },
  { id: "view.previewIn", label: _t("미리보기 확대"), group: _t("도구·보기"), keys: ["Alt+Shift+Equal", "Alt+Shift+NumpadAdd"], run: (s) => previewStep(1)(s) },
  { id: "view.previewOut", label: _t("미리보기 축소"), group: _t("도구·보기"), keys: ["Alt+Shift+Minus", "Alt+Shift+NumpadSubtract"], run: (s) => previewStep(-1)(s) },
  { id: "view.previewFit", label: _t("미리보기 맞춤"), group: _t("도구·보기"), keys: ["Alt+Shift+KeyZ"], run: (s) => s.setPreviewZoom("fit") },

  // ---- not built yet: keep the keys reserved and say so ----
  { id: "later.group", label: _t("클립 그룹"), group: _t("준비 중"), keys: ["Ctrl+KeyG"], hidden: true, run: later(_t("클립 그룹")) },
  { id: "later.speed", label: _t("속도 패널"), group: _t("준비 중"), keys: ["Ctrl+KeyR"], hidden: true, run: later(_t("속도 패널 단축키")) },
  { id: "later.curve", label: _t("곡선 속도"), group: _t("준비 중"), keys: ["Shift+KeyB"], hidden: true, run: later(_t("곡선 속도")) },
  { id: "later.keyframe", label: _t("키프레임 그래프"), group: _t("준비 중"), keys: ["Alt+KeyK"], hidden: true, run: later(_t("키프레임 그래프 단축키")) },
  { id: "later.link", label: _t("링크(연동)"), group: _t("준비 중"), keys: ["Backquote"], hidden: true, run: later(_t("링크(연동)")) },
];

export const COMMAND_GROUPS = [_t("파일"), _t("재생·이동"), _t("편집"), _t("도구·보기"), _t("플러그인")];

/** Adds a command at runtime (plugins). Returns the function that removes it again. */
export function registerCommand(cmd: Command): () => void {
  const at = COMMANDS.findIndex((c) => c.id === cmd.id);
  if (at >= 0) COMMANDS.splice(at, 1);
  COMMANDS.push(cmd);
  refreshCommands();
  return () => {
    const i = COMMANDS.indexOf(cmd);
    if (i >= 0) COMMANDS.splice(i, 1);
    refreshCommands();
  };
}

// ---------- presets ----------

export type PresetId = "default" | "premiere" | "davinci";
export const PRESET_LABEL: Record<PresetId, string> = {
  default: _t("EZ EDIT (기본)"),
  premiere: _t("Adobe Premiere Pro 방식"),
  davinci: _t("DaVinci Resolve 방식"),
};

/** Premiere-style keys; anything not listed keeps the EZ EDIT default. */
const PREMIERE: Record<string, string[]> = {
  "tool.select": ["KeyV"],
  "tool.razor": ["KeyC"],
  "clip.toggleEnabled": ["Shift+KeyE"],
  "clip.split": ["Ctrl+KeyK"],
  "clip.splitAll": ["Ctrl+Shift+KeyK"],
  "toggle.snap": ["KeyS"],
  "toggle.hoverScrub": [],
  "toggle.magnet": [],
  "view.zoomIn": ["Equal", "NumpadAdd"],
  "view.zoomOut": ["Minus", "NumpadSubtract"],
  "edit.delete": ["Delete", "Backspace"],
  "range.fromSelection": ["Shift+KeyX"],
  "clip.selectLeft": [],
  "clip.selectRight": [],
};

/** Resolve-style keys: its blade / selection / snapping keys already match the defaults, the rest differs. */
const DAVINCI: Record<string, string[]> = {
  "clip.toggleEnabled": ["KeyD"],
  "clip.freeze": ["Shift+KeyR"],
  "clip.rippleLeft": ["Shift+BracketLeft"],
  "clip.rippleRight": ["Shift+BracketRight"],
  "clip.selectLeft": ["Alt+BracketLeft"],
  "clip.selectRight": ["Alt+BracketRight"],
  "toggle.magnet": [],
  "toggle.hoverScrub": ["Shift+KeyS"],
  "view.fitTimeline": ["Shift+KeyZ"],
  "edit.redo": ["Ctrl+Shift+KeyZ"],
};

const PRESETS: Record<PresetId, Record<string, string[]>> = { default: {}, premiere: PREMIERE, davinci: DAVINCI };

// ---------- persistence & subscription ----------

const STORAGE_KEY = "ez-shortcuts-v1";

interface Saved {
  preset: PresetId;
  overrides: Record<string, string[]>;
}

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (raw && typeof raw === "object" && raw.overrides) return { preset: raw.preset === "premiere" || raw.preset === "davinci" ? raw.preset : "default", overrides: raw.overrides };
  } catch {
    /* corrupt value: fall back to defaults */
  }
  return { preset: "default", overrides: {} };
}

let state: Saved = load();
let version = 0;
const listeners = new Set<() => void>();
let comboMap: Map<string, Command> | null = null;

function commit(next: Saved) {
  state = next;
  comboMap = null;
  version++;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
  listeners.forEach((l) => l());
}

/** The command list or bindings changed from outside this module: rebuild the key map and re-render menus. */
export function refreshCommands() {
  comboMap = null;
  version++;
  listeners.forEach((l) => l());
}

/** Re-renders the caller whenever bindings change. */
export function useBindingsVersion() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => version,
  );
}

export const currentPreset = () => state.preset;

/** Effective combos of a command: user override, else the active preset, else the default. */
export function keysOf(id: string): string[] {
  if (state.overrides[id]) return state.overrides[id];
  const cmd = COMMANDS.find((c) => c.id === id);
  const p = PRESETS[state.preset]?.[id];
  return p ?? cmd?.keys ?? [];
}

export const isCustomized = () => Object.keys(state.overrides).length > 0;

export function applyPreset(preset: PresetId) {
  commit({ preset, overrides: {} });
}

export function resetBindings() {
  commit({ preset: "default", overrides: {} });
}

/**
 * Sets the combos of a command. A combo that another command already uses is taken away from it
 * (returns that command's label so the caller can tell the user).
 */
export function setKeys(id: string, keys: string[]): string[] {
  const taken: string[] = [];
  const overrides = { ...state.overrides, [id]: keys };
  for (const c of COMMANDS) {
    if (c.id === id) continue;
    const cur = keysOf(c.id);
    const kept = cur.filter((k) => !keys.includes(k));
    if (kept.length !== cur.length) {
      overrides[c.id] = kept;
      taken.push(c.label);
    }
  }
  commit({ ...state, overrides });
  return taken;
}

/** Current bindings as JSON text (for backup / sharing). */
export function exportBindings(): string {
  const keys: Record<string, string[]> = {};
  for (const c of COMMANDS) keys[c.id] = keysOf(c.id);
  return JSON.stringify({ app: "EZ EDIT", kind: "shortcuts", version: 1, preset: state.preset, keys }, null, 2);
}

/** Loads bindings from `exportBindings()` text. Returns how many commands changed, or throws on a wrong file. */
export function importBindings(text: string): number {
  const raw = JSON.parse(text);
  if (!raw || raw.kind !== "shortcuts" || typeof raw.keys !== "object" || !raw.keys) throw new Error(_t("EZ EDIT 단축키 파일이 아닙니다"));
  const preset: PresetId = raw.preset === "premiere" || raw.preset === "davinci" ? raw.preset : "default";
  const overrides: Record<string, string[]> = {};
  let changed = 0;
  const known = new Set(COMMANDS.map((c) => c.id));
  // diff against the preset's own keys so only real changes become overrides
  const base = state;
  state = { preset, overrides: {} };
  for (const [id, keys] of Object.entries(raw.keys as Record<string, unknown>)) {
    if (!known.has(id) || !Array.isArray(keys) || !keys.every((k) => typeof k === "string")) continue;
    const cur = keysOf(id);
    if (cur.length !== keys.length || cur.some((k, i) => k !== keys[i])) {
      overrides[id] = keys as string[];
      changed++;
    }
  }
  state = base;
  commit({ preset, overrides });
  return changed;
}

// ---------- matching ----------

const MODIFIER_CODES = new Set(["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"]);

export function comboOf(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code) || !e.code) return null;
  return [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", e.code].filter(Boolean).join("+");
}

export function commandFor(combo: string): Command | undefined {
  if (!comboMap) {
    comboMap = new Map();
    for (const c of COMMANDS) for (const k of keysOf(c.id)) if (!comboMap.has(k)) comboMap.set(k, c);
  }
  return comboMap.get(combo);
}

// ---------- display ----------

const CODE_LABEL: Record<string, string> = {
  Space: "Space",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Comma: ",",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num −",
  Escape: "Esc",
  Delete: "Del",
  Backspace: "Backspace",
};

export function prettyCombo(combo: string) {
  return combo
    .split("+")
    .map((p) => CODE_LABEL[p] ?? p.replace(/^Key/, "").replace(/^Digit/, ""))
    .join("+");
}

/** First binding of a command as text, for menus and tooltips ("" if unbound). */
export function shortcutLabel(id: string) {
  const k = keysOf(id)[0];
  return k ? prettyCombo(k) : "";
}

// ---------- capture mode (while the editor waits for a key press) ----------

let capturing = false;
export const setCapturing = (v: boolean) => void (capturing = v);

/** Handles one keydown; returns true when it was consumed by a command. */
export function handleKey(e: KeyboardEvent, typing: boolean): boolean {
  if (capturing) return false;
  const combo = comboOf(e);
  if (!combo) return false;
  const cmd = commandFor(combo);
  if (!cmd) return false;
  const s = useStore.getState();
  if (!cmd.global && (typing || s.exportOpen || s.pasteAttrsOpen || s.prefsOpen)) return false;
  e.preventDefault();
  cmd.run(s, e);
  return true;
}
