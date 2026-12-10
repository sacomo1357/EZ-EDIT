// EZ EDIT 플러그인 API 타입 (API 버전 1)
// 플러그인 폴더의 index.js 맨 위에 아래 두 줄을 넣으면 편집기(VS Code 등)에서 자동완성이 됩니다.
//   // @ts-check
//   /// <reference path="../ezedit-plugin.d.ts" />
// 그리고  /** @type {import("../ezedit-plugin").EzEditPlugin} */ export default { activate(api) { ... } }

export type ParamValue = number | boolean | string;

/** 선택한 클립의 데이터 (필요한 부분만 적었습니다. 전체 구조는 프로젝트 파일(.ezproj)과 같습니다) */
export interface Clip {
  id: string;
  trackId: string;
  type: "video" | "image" | "audio" | "text" | "adjustment" | "compound";
  mediaId?: string;
  /** 타임라인 시작 위치(초) */
  start: number;
  /** 원본 시작점(초) */
  in: number;
  /** 타임라인 길이(초) */
  duration: number;
  name?: string;
  disabled?: boolean;
  transform: {
    x: number;
    y: number;
    scale: number;
    scaleX: number;
    scaleY: number;
    /** 도(시계 방향) */
    rotation: number;
    anchorX: number;
    anchorY: number;
    /** 0..1 */
    opacity: number;
  };
  audio: { volumeDb: number; fadeIn: number; fadeOut: number };
  text?: { text: string; fontFamily: string; fontSize: number; color: string; [k: string]: unknown };
  /** 플러그인 효과 목록 (id 는 "<플러그인id>:<효과id>") */
  fx?: { id: string; params: Record<string, ParamValue>; off?: boolean }[];
  [k: string]: unknown;
}

export interface Track {
  id: string;
  kind: "main" | "overlay" | "audio";
  name: string;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
}

export interface Project {
  version: 1;
  name: string;
  aspect: string;
  /** 프로젝트 해상도(px) */
  width: number;
  height: number;
  fps: number;
  media: { id: string; kind: "video" | "image" | "audio"; name: string; path: string; duration: number; [k: string]: unknown }[];
  tracks: Track[];
  clips: Clip[];
  markers?: { id: string; time: number }[];
}

/**
 * 편집기 전체 상태. 읽기(project, playhead, selectedIds …)와 동작(addText, splitAtPlayhead, setPlayhead …)이
 * 모두 들어 있습니다. 모든 키는 `Object.keys(api.editor.getState())` 로 확인하세요.
 */
export interface EditorState {
  project: Project;
  /** 재생 헤드(초) */
  playhead: number;
  playing: boolean;
  selectedIds: string[];
  selectedClipId: string | null;
  setPlayhead(t: number): void;
  setPlaying(v: boolean): void;
  togglePlay(): void;
  select(id: string | null): void;
  selectIds(ids: string[]): void;
  addText(): void;
  addAdjustment(): void;
  addMediaClip(mediaId: string, trackId?: string, start?: number): void;
  splitAtPlayhead(): void;
  splitAt(clipId: string, t: number): void;
  deleteSelected(): void;
  addMarker(): void;
  undo(): void;
  redo(): void;
  updateClip(id: string, patch: Partial<Clip>, undoKey?: string): void;
  updateTransform(id: string, patch: Partial<Clip["transform"]>, undoKey?: string): void;
  updateText(id: string, patch: Record<string, unknown>, undoKey?: string): void;
  notify(text: string, kind?: "info" | "error"): void;
  [k: string]: any;
}

/* ---------- 효과 ---------- */

export type ParamOption = string | number | { value: string | number; label: string };

/** 효과의 슬라이더·체크박스 등을 선언하면 인스펙터에 컨트롤이 자동으로 만들어집니다 */
export interface ParamDef {
  /** params 객체의 키 */
  key: string;
  /** 화면에 보일 이름 (생략하면 key) */
  label?: string;
  /** 기본값은 "number" */
  type?: "number" | "boolean" | "select" | "color" | "text";
  min?: number;
  max?: number;
  step?: number;
  default?: ParamValue;
  /** 숫자 뒤에 붙는 단위 표시 ("%", "px" …) */
  unit?: string;
  /** type: "select" 일 때의 선택지 */
  options?: ParamOption[];
}

export interface FxFrame {
  /** 클립 그림의 크기(px) — ctx.canvas 의 크기와 같습니다 */
  width: number;
  height: number;
  /** 클립이 시작한 뒤 흐른 시간(초) / 타임라인 시간(초) */
  time: number;
  timelineTime: number;
  fps: number;
  frame: number;
  clip: Clip;
  project: Project;
}

export interface FxInfo {
  fps: number;
  /** 타임라인 위의 클립 길이(초) */
  duration: number;
  clip: Clip;
  project: Project;
}

export interface VideoEffect {
  /** 플러그인 안에서 유일한 id (영문·숫자·-_) */
  id: string;
  /** 효과 목록에 보일 이름 */
  name: string;
  params?: ParamDef[];
  /**
   * 미리보기: ctx 는 클립 그림이 이미 그려진 캔버스입니다. 그 위에 덧그리거나 `ctx.filter` /
   * `getImageData` / `putImageData` 로 픽셀을 바꾸세요. 매 프레임 호출되니 가볍게 만드세요.
   */
  canvas?(ctx: CanvasRenderingContext2D, frame: FxFrame, params: Record<string, any>): void;
  /**
   * 내보내기: ffmpeg 비디오 필터 문자열(예: "eq=brightness=0.1", "hue=s=0"). 배열이면 순서대로 이어 붙입니다.
   * 이 함수가 없으면 효과는 미리보기에만 보이고, 내보내기 때 경고가 표시됩니다.
   */
  ffmpeg?(params: Record<string, any>, info: FxInfo): string | string[] | void;
}

/* ---------- UI ---------- */

/**
 * 화면 조각을 만드는 두 가지 방법.
 *  1) render(el, ctx): el(DOM 요소) 안에 마음대로 그립니다. 정리 함수를 돌려주거나 { update, destroy } 를 돌려줄 수 있습니다.
 *     update 가 있으면 ctx 가 바뀔 때 다시 그리지 않고 update(ctx) 만 부릅니다.
 *  2) component: React 함수 컴포넌트. api.React / api.h 로 만듭니다 (JSX 없이: api.h("div", null, "안녕")).
 */
export type RenderFn = (
  el: HTMLElement,
  ctx: any,
) => void | (() => void) | { update?: (ctx: any) => void; destroy?: () => void };

export interface ViewSpec {
  render?: RenderFn;
  component?: (props: any) => any;
}

/** 아이콘: lucide 아이콘 이름("Sparkles", "Wand2" …), "<svg …>" 문자열, 또는 짧은 글자/이모지 */
export type IconSpec = string;

export interface ToolbarButtonSpec {
  id: string;
  title: string;
  icon?: IconSpec;
  onClick(): void;
  /** true 를 돌려주면 눌린 모양으로 표시 */
  active?(): boolean;
  disabled?(): boolean;
}

export interface PanelSpec extends ViewSpec {
  id: string;
  title: string;
  icon?: IconSpec;
}

export interface InspectorSectionSpec extends ViewSpec {
  id: string;
  title: string;
  /** 이 구역을 보일 클립 조건 (생략하면 모든 클립) */
  when?(clip: Clip): boolean;
}
// InspectorSectionSpec 의 render/component 는 { clip, project } 를 ctx / props 로 받습니다.

export interface DialogSpec extends ViewSpec {
  id?: string;
  title: string;
  width?: number;
  ctx?: unknown;
}

export interface MenuItemSpec {
  id: string;
  label: string;
  shortcut?: string;
  onClick(): void;
}

export interface ClipMenuItemSpec {
  id: string;
  label: string;
  when?(clip: Clip): boolean;
  onClick(clip: Clip): void;
}

export interface CommandSpec {
  id: string;
  label: string;
  /** 기본 단축키, 예: ["Ctrl+Shift+KeyH"] — 사용자가 환경설정 → 단축키 에서 바꿀 수 있습니다 */
  keys?: string[];
  /** 입력칸에 포커스가 있어도 동작 */
  global?: boolean;
  run(): void;
}

type Disposer = () => void;

/* ---------- 이벤트 ---------- */

export interface EventMap {
  "app:ready": () => void;
  "project:changed": (project: Project) => void;
  "playhead:changed": (seconds: number) => void;
  "selection:changed": (clips: Clip[]) => void;
  /** ffmpeg 내보내기 인자 목록을 받습니다. 새 배열을 돌려주면 그걸로 실행합니다 (고급) */
  "export:args": (args: string[], settings: Record<string, unknown>) => string[] | void | Promise<string[] | void>;
  "export:done": (outputPath: string) => void;
}

/* ---------- API ---------- */

export interface EzEditApi {
  /** 이 플러그인이 맞춘 API 버전 */
  readonly apiVersion: number;
  /** EZ EDIT 앱 버전 */
  readonly appVersion: string;
  readonly plugin: { id: string; name: string; version: string; dir: string };
  /** 앱이 쓰는 React — 따로 설치하지 말고 이걸 쓰세요 */
  readonly React: typeof import("react");
  /** React.createElement 단축 */
  h: typeof import("react").createElement;

  ui: {
    addToolbarButton(spec: ToolbarButtonSpec): Disposer;
    /** 왼쪽 리소스 패널에 새 탭 추가 */
    addPanel(spec: PanelSpec): Disposer;
    /** 클립을 선택하면 인스펙터의 '플러그인' 탭에 구역 추가. render ctx = { clip, project } */
    addInspectorSection(spec: InspectorSectionSpec): Disposer;
    /** 앱 메뉴(☰)에 항목 추가 */
    addMenuItem(spec: MenuItemSpec): Disposer;
    /** 타임라인 클립 우클릭 메뉴에 항목 추가 */
    addClipMenuItem(spec: ClipMenuItemSpec): Disposer;
    openDialog(spec: DialogSpec): { close: Disposer };
    /** 앱 전체에 CSS 추가 — 어떤 부분이든 모양을 바꿀 수 있습니다 */
    addStyle(css: string): Disposer;
    /** 루트 CSS 변수 변경 (예: { "--accent": "#ff6b6b" }) */
    setCssVars(vars: Record<string, string>): Disposer;
    notify(text: string, kind?: "info" | "error"): void;
    confirm(message: string, title?: string): Promise<boolean>;
    pickFile(opts?: { title?: string; filters?: { name: string; extensions: string[] }[]; multiple?: boolean }): Promise<string | string[] | null>;
    pickFolder(title?: string): Promise<string | null>;
    saveFile(opts?: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  };

  commands: {
    register(spec: CommandSpec): Disposer;
  };

  editor: {
    getState(): EditorState;
    subscribe(fn: (state: EditorState, prev: EditorState) => void): Disposer;
    /** 되돌리기(Ctrl+Z)가 가능한 방식으로 프로젝트 수정: edit(p => { p.clips[0].start = 2 }) */
    edit(recipe: (draft: Project) => void, undoKey?: string): void;
    selectedClips(): Clip[];
    /** 이 플러그인의 효과를 클립에 붙이기 (effectId 는 플러그인 id 접두어 없이) */
    addFx(clipId: string, effectId: string, params?: Record<string, ParamValue>): void;
  };

  engine: {
    addVideoEffect(def: VideoEffect): Disposer;
    /** 미리보기 캔버스의 맨 아래/맨 위에 그리기 (미리보기 전용, 내보내기에는 반영되지 않습니다) */
    onBeforeDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: Project }) => void): Disposer;
    onAfterDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: Project }) => void): Disposer;
  };

  events: {
    on<K extends keyof EventMap>(name: K, fn: EventMap[K]): Disposer;
    on(name: string, fn: (...args: any[]) => any): Disposer;
    emit(name: string, ...args: unknown[]): void;
  };

  /** 플러그인별로 분리된 저장소 (JSON 값, 앱을 껐다 켜도 유지) */
  storage: {
    get<T = unknown>(key: string, fallback?: T): T;
    set(key: string, value: unknown): void;
    remove(key: string): void;
  };

  fs: {
    readText(path: string): Promise<string>;
    writeText(path: string, text: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    /** 이 플러그인 폴더 안의 파일 읽기 (상대 경로만) */
    readPluginFile(relPath: string): Promise<string>;
  };

  /** 제한 없는 탈출구: 편집기 스토어, Rust 백엔드, Tauri invoke. 꼭 필요할 때만 쓰세요 */
  internals: { useStore: any; backend: any; invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> };

  /** 콘솔과 앱 로그 파일에 기록 */
  log(...args: unknown[]): void;
}

export interface EzEditPlugin {
  /** 플러그인이 켜질 때 한 번 호출됩니다 (async 가능). 등록한 UI·명령·효과·이벤트는 꺼질 때 자동으로 정리됩니다 */
  activate(api: EzEditApi): void | Promise<void>;
  /** 꺼지거나 다시 불러오기 직전에 호출됩니다. 타이머·외부 자원이 있을 때만 정리하세요 */
  deactivate?(): void | Promise<void>;
}

export interface PluginManifest {
  /** 영문·숫자·-_. , 폴더 이름과 같게 */
  id: string;
  name: string;
  version: string;
  /** 현재 1 */
  apiVersion?: number;
  author?: string;
  description?: string;
  /** 시작 파일 (기본 index.js) */
  main?: string;
}
