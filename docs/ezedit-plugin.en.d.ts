// EZ EDIT plugin API types (API version 1)
// Put the two lines below at the top of your plugin folder's index.js to get autocomplete in your editor (VS Code etc.).
//   // @ts-check
//   /// <reference path="../ezedit-plugin.d.ts" />
// and then:  /** @type {import("../ezedit-plugin").EzEditPlugin} */ export default { activate(api) { ... } }

export type ParamValue = number | boolean | string;

/** Data of a clip (only the useful parts are listed; the full structure is the same as the project file, .ezproj) */
export interface Clip {
  id: string;
  trackId: string;
  type: "video" | "image" | "audio" | "text" | "adjustment" | "compound";
  mediaId?: string;
  /** Start position on the timeline (seconds) */
  start: number;
  /** Start point in the source (seconds) */
  in: number;
  /** Length on the timeline (seconds) */
  duration: number;
  name?: string;
  disabled?: boolean;
  transform: {
    x: number;
    y: number;
    scale: number;
    scaleX: number;
    scaleY: number;
    /** Degrees (clockwise) */
    rotation: number;
    anchorX: number;
    anchorY: number;
    /** 0..1 */
    opacity: number;
  };
  audio: { volumeDb: number; fadeIn: number; fadeOut: number };
  text?: { text: string; fontFamily: string; fontSize: number; color: string; [k: string]: unknown };
  /** Plugin effects (id is "<pluginId>:<effectId>") */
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
  /** Project resolution (px) */
  width: number;
  height: number;
  fps: number;
  media: { id: string; kind: "video" | "image" | "audio"; name: string; path: string; duration: number; [k: string]: unknown }[];
  tracks: Track[];
  clips: Clip[];
  markers?: { id: string; time: number }[];
}

/**
 * The whole editor state. It holds both reads (project, playhead, selectedIds …) and actions (addText,
 * splitAtPlayhead, setPlayhead …). See every key with `Object.keys(api.editor.getState())`.
 */
export interface EditorState {
  project: Project;
  /** Playhead (seconds) */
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

/* ---------- Effects ---------- */

export type ParamOption = string | number | { value: string | number; label: string };

/** Declare an effect's sliders, checkboxes and so on, and the inspector builds the controls automatically */
export interface ParamDef {
  /** Key in the params object */
  key: string;
  /** Name shown on screen (key if omitted) */
  label?: string;
  /** Defaults to "number" */
  type?: "number" | "boolean" | "select" | "color" | "text";
  min?: number;
  max?: number;
  step?: number;
  default?: ParamValue;
  /** Unit shown after a number ("%", "px" …) */
  unit?: string;
  /** Choices when type is "select" */
  options?: ParamOption[];
}

export interface FxFrame {
  /** Size of the clip's picture (px) — the same as ctx.canvas */
  width: number;
  height: number;
  /** Seconds since the clip started / timeline time (seconds) */
  time: number;
  timelineTime: number;
  fps: number;
  frame: number;
  clip: Clip;
  project: Project;
}

export interface FxInfo {
  fps: number;
  /** Clip length on the timeline (seconds) */
  duration: number;
  clip: Clip;
  project: Project;
}

export interface VideoEffect {
  /** Unique id inside the plugin (letters, digits, -_) */
  id: string;
  /** Name shown in the effect list */
  name: string;
  params?: ParamDef[];
  /**
   * Preview: ctx is a canvas on which the clip's picture is already drawn. Draw over it, or change pixels with
   * `ctx.filter` / `getImageData` / `putImageData`. It is called every frame, so keep it light.
   */
  canvas?(ctx: CanvasRenderingContext2D, frame: FxFrame, params: Record<string, any>): void;
  /**
   * Export: an ffmpeg video filter string (e.g. "eq=brightness=0.1", "hue=s=0"). An array is joined in order.
   * Without this function the effect only shows in the preview, and a warning is shown when exporting.
   */
  ffmpeg?(params: Record<string, any>, info: FxInfo): string | string[] | void;
}

/* ---------- UI ---------- */

/**
 * Two ways to build a piece of UI.
 *  1) render(el, ctx): draw anything you like inside el (a DOM element). You can return a cleanup function or { update, destroy }.
 *     If update exists, it is called instead of re-rendering when ctx changes.
 *  2) component: a React function component. Build it with api.React / api.h (without JSX: api.h("div", null, "Hello")).
 */
export type RenderFn = (
  el: HTMLElement,
  ctx: any,
) => void | (() => void) | { update?: (ctx: any) => void; destroy?: () => void };

export interface ViewSpec {
  render?: RenderFn;
  component?: (props: any) => any;
}

/** Icon: a lucide icon name ("Sparkles", "Wand2" …), an "<svg …>" string, or a short character/emoji */
export type IconSpec = string;

export interface ToolbarButtonSpec {
  id: string;
  title: string;
  icon?: IconSpec;
  onClick(): void;
  /** Return true to show the button as pressed */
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
  /** Which clips show this section (all clips if omitted) */
  when?(clip: Clip): boolean;
}
// An InspectorSectionSpec's render/component receives { clip, project } as ctx / props.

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
  /** Default shortcuts, e.g. ["Ctrl+Shift+KeyH"] — users can change them in Preferences → Shortcuts */
  keys?: string[];
  /** Also runs while a text field has focus */
  global?: boolean;
  run(): void;
}

type Disposer = () => void;

/* ---------- Events ---------- */

export interface EventMap {
  "app:ready": () => void;
  "project:changed": (project: Project) => void;
  "playhead:changed": (seconds: number) => void;
  "selection:changed": (clips: Clip[]) => void;
  /** Receives the ffmpeg export argument list. Return a new array to run that instead (advanced) */
  "export:args": (args: string[], settings: Record<string, unknown>) => string[] | void | Promise<string[] | void>;
  "export:done": (outputPath: string) => void;
}

/* ---------- API ---------- */

export interface EzEditApi {
  /** The API version this plugin targets */
  readonly apiVersion: number;
  /** EZ EDIT app version */
  readonly appVersion: string;
  readonly plugin: { id: string; name: string; version: string; dir: string };
  /** The React the app uses — use this instead of installing your own */
  readonly React: typeof import("react");
  /** Shorthand for React.createElement */
  h: typeof import("react").createElement;

  ui: {
    addToolbarButton(spec: ToolbarButtonSpec): Disposer;
    /** Adds a new tab to the left resource panel */
    addPanel(spec: PanelSpec): Disposer;
    /** Adds a section to the inspector's 'Plugin' tab when a clip is selected. render ctx = { clip, project } */
    addInspectorSection(spec: InspectorSectionSpec): Disposer;
    /** Adds an item to the app menu (☰) */
    addMenuItem(spec: MenuItemSpec): Disposer;
    /** Adds an item to the timeline clip right-click menu */
    addClipMenuItem(spec: ClipMenuItemSpec): Disposer;
    openDialog(spec: DialogSpec): { close: Disposer };
    /** Adds app-wide CSS — you can change the look of any part */
    addStyle(css: string): Disposer;
    /** Changes root CSS variables (e.g. { "--accent": "#ff6b6b" }) */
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
    /** Modifies the project in an undoable (Ctrl+Z) way: edit(p => { p.clips[0].start = 2 }) */
    edit(recipe: (draft: Project) => void, undoKey?: string): void;
    selectedClips(): Clip[];
    /** Attaches this plugin's effect to a clip (effectId without the plugin id prefix) */
    addFx(clipId: string, effectId: string, params?: Record<string, ParamValue>): void;
  };

  engine: {
    addVideoEffect(def: VideoEffect): Disposer;
    /** Draws at the very bottom / top of the preview canvas (preview only, not applied to the export) */
    onBeforeDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: Project }) => void): Disposer;
    onAfterDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: Project }) => void): Disposer;
  };

  events: {
    on<K extends keyof EventMap>(name: K, fn: EventMap[K]): Disposer;
    on(name: string, fn: (...args: any[]) => any): Disposer;
    emit(name: string, ...args: unknown[]): void;
  };

  /** Storage separate for each plugin (JSON values, kept across app restarts) */
  storage: {
    get<T = unknown>(key: string, fallback?: T): T;
    set(key: string, value: unknown): void;
    remove(key: string): void;
  };

  fs: {
    readText(path: string): Promise<string>;
    writeText(path: string, text: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    /** Reads a file inside this plugin's folder (relative paths only) */
    readPluginFile(relPath: string): Promise<string>;
  };

  /** Unrestricted escape hatch: the editor store, the Rust backend, Tauri invoke. Use only when you really have to */
  internals: { useStore: any; backend: any; invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> };

  /** Writes to the console and the app's log file */
  log(...args: unknown[]): void;
}

export interface EzEditPlugin {
  /** Called once when the plugin is turned on (may be async). UI, commands, effects and events you registered are cleaned up automatically when it is turned off */
  activate(api: EzEditApi): void | Promise<void>;
  /** Called just before the plugin is turned off or reloaded. Only clean up timers and external resources */
  deactivate?(): void | Promise<void>;
}

export interface PluginManifest {
  /** Letters, digits, -_. — the same as the folder name */
  id: string;
  name: string;
  version: string;
  /** Currently 1 */
  apiVersion?: number;
  author?: string;
  description?: string;
  /** Entry file (default index.js) */
  main?: string;
}
