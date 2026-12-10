import { create } from "zustand";
import type { ReactNode } from "react";
import type { Clip, ClipFx, Project } from "../../types";

/**
 * Everything plugins contribute to the app lives here, tagged with the plugin that added it, so a plugin can be
 * switched off (or reloaded) by dropping its entries. The UI reads this store; the render / export pipelines
 * read it with getState().
 */

/** A UI piece either draws into a DOM element (`render`) or is a React function component (`component`). */
export type RenderFn = (el: HTMLElement, ctx: any) => void | (() => void) | { update?: (ctx: any) => void; destroy?: () => void };
export interface ViewSpec {
  render?: RenderFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component?: (props: any) => ReactNode;
}

export type PluginState = "off" | "loading" | "on" | "error";

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  apiVersion: number;
  folder: string;
  dir: string;
  mainPath: string;
  stamp: number;
  state: PluginState;
  error?: string;
}

interface Owned {
  pluginId: string;
  id: string;
}

export interface ToolbarItem extends Owned {
  title: string;
  /** lucide icon name ("Sparkles"), an inline `<svg …>` string, or a short text / emoji */
  icon?: string;
  onClick: () => void;
  active?: () => boolean;
  disabled?: () => boolean;
}

export interface PanelItem extends Owned, ViewSpec {
  title: string;
  icon?: string;
}

export interface SectionItem extends Owned, ViewSpec {
  title: string;
  /** show only for these clips (default: every clip) */
  when?: (clip: Clip) => boolean;
}

export interface MenuItem extends Owned {
  label: string;
  shortcut?: string;
  onClick: () => void;
}

export interface ClipMenuItem extends Owned {
  label: string;
  when?: (clip: Clip) => boolean;
  onClick: (clip: Clip) => void;
}

export interface DialogItem extends Owned, ViewSpec {
  title: string;
  width?: number;
  ctx?: unknown;
}

export interface ParamDef {
  key: string;
  label?: string;
  type?: "number" | "boolean" | "select" | "color" | "text";
  min?: number;
  max?: number;
  step?: number;
  default?: number | boolean | string;
  unit?: string;
  options?: (string | number | { value: string | number; label: string })[];
}

/** What a canvas effect gets for the frame being drawn. */
export interface FxFrame {
  /** size of the clip's own picture, px */
  width: number;
  height: number;
  /** seconds since the clip started / timeline seconds */
  time: number;
  timelineTime: number;
  fps: number;
  frame: number;
  clip: Clip;
  project: Project;
}

export interface FxInfo {
  fps: number;
  /** clip length on the timeline, seconds */
  duration: number;
  clip: Clip;
  project: Project;
}

export interface EffectItem extends Owned {
  /** `pluginId:effectId` */
  fullId: string;
  name: string;
  params: ParamDef[];
  canvas?: (ctx: CanvasRenderingContext2D, frame: FxFrame, params: Record<string, any>) => void;
  ffmpeg?: (params: Record<string, any>, info: FxInfo) => string | string[] | void;
}

export interface DrawHook {
  pluginId: string;
  phase: "before" | "after";
  fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: Project }) => void;
}

interface PluginStore {
  plugins: PluginInfo[];
  toolbar: ToolbarItem[];
  panels: PanelItem[];
  sections: SectionItem[];
  menu: MenuItem[];
  clipMenu: ClipMenuItem[];
  dialogs: DialogItem[];
  effects: EffectItem[];
  drawHooks: DrawHook[];
}

export const usePlugins = create<PluginStore>()(() => ({
  plugins: [],
  toolbar: [],
  panels: [],
  sections: [],
  menu: [],
  clipMenu: [],
  dialogs: [],
  effects: [],
  drawHooks: [],
}));

type ListKey = "toolbar" | "panels" | "sections" | "menu" | "clipMenu" | "dialogs" | "effects" | "drawHooks";

/** Adds an entry (replacing one with the same plugin + id) and returns the function that removes it. */
export function contribute<K extends ListKey>(key: K, item: PluginStore[K][number]): () => void {
  const o = item as Partial<Owned>;
  usePlugins.setState(
    (s) =>
      ({
        [key]: [...(s[key] as Owned[]).filter((x) => !(o.id != null && x.id === o.id && x.pluginId === o.pluginId)), item],
      }) as Partial<PluginStore>,
  );
  return () => usePlugins.setState((s) => ({ [key]: (s[key] as unknown[]).filter((x) => x !== item) }) as Partial<PluginStore>);
}

/** Drops everything one plugin contributed. */
export function removeContributions(pluginId: string) {
  usePlugins.setState((s) => ({
    toolbar: s.toolbar.filter((x) => x.pluginId !== pluginId),
    panels: s.panels.filter((x) => x.pluginId !== pluginId),
    sections: s.sections.filter((x) => x.pluginId !== pluginId),
    menu: s.menu.filter((x) => x.pluginId !== pluginId),
    clipMenu: s.clipMenu.filter((x) => x.pluginId !== pluginId),
    dialogs: s.dialogs.filter((x) => x.pluginId !== pluginId),
    effects: s.effects.filter((x) => x.pluginId !== pluginId),
    drawHooks: s.drawHooks.filter((x) => x.pluginId !== pluginId),
  }));
}

export function patchPlugin(id: string, patch: Partial<PluginInfo>) {
  usePlugins.setState((s) => ({ plugins: s.plugins.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
}

/* ---------- errors ---------- */

const lastToast = new Map<string, number>();
let reporter: (pluginId: string, where: string, e: unknown) => void = () => {};
export const setErrorReporter = (fn: typeof reporter) => void (reporter = fn);

/** Runs a plugin callback; a throw is reported (log + one toast per few seconds) instead of breaking the app. */
export function guard<T>(pluginId: string, where: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    const key = `${pluginId}/${where}`;
    if (Date.now() - (lastToast.get(key) ?? 0) > 5000) {
      lastToast.set(key, Date.now());
      reporter(pluginId, where, e);
    }
    return undefined;
  }
}

/* ---------- effect helpers (used by render.ts, export.ts and the inspector) ---------- */

export const effectById = (fullId: string) => usePlugins.getState().effects.find((e) => e.fullId === fullId);

/** Default value of every parameter an effect declares. */
export function defaultParams(e: EffectItem): ClipFx["params"] {
  const out: ClipFx["params"] = {};
  for (const p of e.params) {
    const t = p.type ?? "number";
    out[p.key] = p.default ?? (t === "number" ? (p.min ?? 0) : t === "boolean" ? false : t === "color" ? "#ffffff" : t === "select" ? optionValue(p.options?.[0]) : "");
  }
  return out;
}

export function optionValue(o: NonNullable<ParamDef["options"]>[number] | undefined): string | number {
  return o == null ? "" : typeof o === "object" ? o.value : o;
}

/** Effects of a clip that this session knows how to draw (their plugin is on and they have a canvas function). */
export function activeCanvasFx(c: Clip) {
  if (!c.fx?.length) return null;
  const out: { fx: ClipFx; def: EffectItem }[] = [];
  for (const fx of c.fx) {
    if (fx.off) continue;
    const def = effectById(fx.id);
    if (def?.canvas) out.push({ fx, def });
  }
  return out.length ? out : null;
}
