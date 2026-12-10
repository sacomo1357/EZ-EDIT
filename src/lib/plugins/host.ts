import * as React from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { useStore } from "../../store";
import type { Clip } from "../../types";
import { backend, inTauri } from "../backend";
import { patchSettings, settings } from "../settings";
import { registerCommand } from "../shortcuts";
import { appVersion } from "../update";
import {
  contribute,
  guard,
  patchPlugin,
  removeContributions,
  setErrorReporter,
  usePlugins,
  type DialogItem,
  type EffectItem,
  type ParamDef,
  type PluginInfo,
  type RenderFn,
} from "./registry";
import guideMd from "../../../docs/PLUGIN_GUIDE.md?raw";
import typesDts from "../../../docs/ezedit-plugin.d.ts?raw";
import { templateIndex, templateManifest } from "./template";
import { _t, lang } from "../i18n";

/**
 * The guide and the types are written in Korean (PLUGIN_GUIDE.md, ezedit-plugin.d.ts). Other languages
 * add PLUGIN_GUIDE.<code>.md and ezedit-plugin.<code>.d.ts next to them; a language without its own files
 * gets the English ones.
 */
const guideFiles = import.meta.glob<string>("../../../docs/PLUGIN_GUIDE.*.md", { eager: true, query: "?raw", import: "default" });
const typesFiles = import.meta.glob<string>("../../../docs/ezedit-plugin.*.d.ts", { eager: true, query: "?raw", import: "default" });

function docFor(files: Record<string, string>, korean: string, ext: string): string {
  if (lang === "ko") return korean;
  const find = (code: string) => Object.entries(files).find(([p]) => p.endsWith(`.${code}${ext}`))?.[1];
  return find(lang) ?? find("en") ?? korean;
}

/** Bumped when the plugin API changes in a way old plugins cannot follow. */
export const API_VERSION = 1;

/* ---------- events ---------- */

interface Handler {
  pluginId: string;
  fn: (...a: any[]) => any;
}
const handlers = new Map<string, Set<Handler>>();

export const hasHandlers = (name: string) => (handlers.get(name)?.size ?? 0) > 0;

/** Calls every handler of an event (errors are reported, never thrown). */
export function emit(name: string, ...args: unknown[]) {
  for (const h of [...(handlers.get(name) ?? [])]) guard(h.pluginId, `events.on("${name}")`, () => h.fn(...args));
}

/** Passes `value` through the handlers one after another; a handler that returns something replaces it. */
export async function emitChain<T>(name: string, value: T, ...rest: unknown[]): Promise<T> {
  let v = value;
  for (const h of [...(handlers.get(name) ?? [])]) {
    try {
      const r = await h.fn(v, ...rest);
      if (r !== undefined) v = r as T;
    } catch (e) {
      guard(h.pluginId, `events.on("${name}")`, () => {
        throw e;
      });
    }
  }
  return v;
}

/* ---------- paths ---------- */

/** The folder plugins are read from: the one in Preferences, else the app's own `plugins` folder. */
export async function extensionDir(): Promise<string> {
  const d = settings().extDir.trim();
  return d || backend.pluginsDir();
}

const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${name}`;

/* ---------- the API a plugin receives ---------- */

interface Active {
  disposers: (() => void)[];
  entry: any;
}
const active = new Map<string, Active>();
let dialogSeq = 0;

function buildApi(info: PluginInfo, version: string, track: (d: () => void) => void) {
  const pid = info.id;
  const own = (id: string) => `${pid}:${id}`;
  const ns = (key: string) => `ez-plugin:${pid}:${key}`;
  const g = <T>(where: string, fn: () => T) => guard(pid, where, fn);
  const view = (spec: { render?: RenderFn; component?: (p: any) => React.ReactNode }, what: string) => {
    if (!spec.render && !spec.component) throw new Error(_t("{0}: render(el, ctx) 또는 component가 필요합니다", what));
  };

  const api = {
    apiVersion: API_VERSION,
    appVersion: version,
    plugin: { id: pid, name: info.name, version: info.version, dir: info.dir },
    React,
    h: React.createElement,

    ui: {
      addToolbarButton(spec: { id: string; title: string; icon?: string; onClick: () => void; active?: () => boolean; disabled?: () => boolean }) {
        const d = contribute("toolbar", {
          pluginId: pid,
          id: spec.id,
          title: spec.title,
          icon: spec.icon,
          onClick: () => void g(`toolbar:${spec.id}`, spec.onClick),
          active: spec.active ? () => !!g(`toolbar:${spec.id}.active`, spec.active!) : undefined,
          disabled: spec.disabled ? () => !!g(`toolbar:${spec.id}.disabled`, spec.disabled!) : undefined,
        });
        track(d);
        return d;
      },
      addPanel(spec: { id: string; title: string; icon?: string; render?: RenderFn; component?: (p: any) => React.ReactNode }) {
        view(spec, "addPanel");
        const d = contribute("panels", { pluginId: pid, ...spec });
        track(d);
        return d;
      },
      addInspectorSection(spec: { id: string; title: string; when?: (clip: Clip) => boolean; render?: RenderFn; component?: (p: any) => React.ReactNode }) {
        view(spec, "addInspectorSection");
        const d = contribute("sections", {
          pluginId: pid,
          ...spec,
          when: spec.when ? (c: Clip) => !!g(`section:${spec.id}.when`, () => spec.when!(c)) : undefined,
        });
        track(d);
        return d;
      },
      addMenuItem(spec: { id: string; label: string; shortcut?: string; onClick: () => void }) {
        const d = contribute("menu", { pluginId: pid, ...spec, onClick: () => void g(`menu:${spec.id}`, spec.onClick) });
        track(d);
        return d;
      },
      addClipMenuItem(spec: { id: string; label: string; when?: (clip: Clip) => boolean; onClick: (clip: Clip) => void }) {
        const d = contribute("clipMenu", {
          pluginId: pid,
          ...spec,
          when: spec.when ? (c: Clip) => !!g(`clipMenu:${spec.id}.when`, () => spec.when!(c)) : undefined,
          onClick: (c: Clip) => void g(`clipMenu:${spec.id}`, () => spec.onClick(c)),
        });
        track(d);
        return d;
      },
      openDialog(spec: { id?: string; title: string; width?: number; ctx?: unknown; render?: RenderFn; component?: (p: any) => React.ReactNode }) {
        view(spec, "openDialog");
        const item: DialogItem = { ...spec, pluginId: pid, id: spec.id ?? `dialog-${++dialogSeq}` };
        const d = contribute("dialogs", item);
        track(d);
        return { close: d };
      },
      /** Adds CSS to the whole app (restyle anything). Returns a function that removes it. */
      addStyle(css: string) {
        const el = document.createElement("style");
        el.dataset.plugin = pid;
        el.textContent = css;
        document.head.appendChild(el);
        const d = () => el.remove();
        track(d);
        return d;
      },
      /** Sets CSS variables on the document root, e.g. `{ "--accent": "#ff6b6b" }`. */
      setCssVars(vars: Record<string, string>) {
        const root = document.documentElement.style;
        const before = Object.keys(vars).map((k) => [k, root.getPropertyValue(k)] as const);
        for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
        const d = () => before.forEach(([k, v]) => (v ? root.setProperty(k, v) : root.removeProperty(k)));
        track(d);
        return d;
      },
      notify: (text: string, kind: "info" | "error" = "info") => useStore.getState().notify(text, kind),
      confirm: (message: string, title = info.name) => ask(message, { title, kind: "warning" }),
      pickFile: async (opts: { title?: string; filters?: { name: string; extensions: string[] }[]; multiple?: boolean } = {}) => {
        const r = await open({ title: opts.title, filters: opts.filters, multiple: !!opts.multiple });
        return r ?? null;
      },
      pickFolder: async (title?: string) => {
        const r = await open({ title, directory: true, multiple: false });
        return Array.isArray(r) ? (r[0] ?? null) : (r ?? null);
      },
      saveFile: async (opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] } = {}) =>
        (await save(opts)) ?? null,
    },

    commands: {
      /** Adds a command to the shortcut list (Preferences → 단축키 → 플러그인). `keys` are defaults like "Ctrl+Shift+KeyG". */
      register(spec: { id: string; label: string; keys?: string[]; global?: boolean; run: () => void }) {
        const d = registerCommand({
          id: own(spec.id),
          label: `${spec.label}  · ${info.name}`,
          group: _t("플러그인"),
          keys: spec.keys ?? [],
          global: spec.global,
          run: () => void g(`command:${spec.id}`, spec.run),
        });
        track(d);
        return d;
      },
    },

    editor: {
      /** The whole editor store: current project, playhead, selection … and every action (addText, splitAtPlayhead, …). */
      getState: () => useStore.getState(),
      /** `fn(state, previousState)` runs after every change. */
      subscribe(fn: (s: ReturnType<typeof useStore.getState>, prev: ReturnType<typeof useStore.getState>) => void) {
        const d = useStore.subscribe((s, prev) => void g("editor.subscribe", () => fn(s, prev)));
        track(d);
        return d;
      },
      /** Changes the project the undoable way: `edit(draft => { draft.clips[0].start = 2 })`. */
      edit: (recipe: (draft: any) => void, undoKey?: string) => useStore.getState().edit(recipe, undoKey),
      selectedClips: () => {
        const s = useStore.getState();
        return s.project.clips.filter((c) => s.selectedIds.includes(c.id));
      },
      /** Puts one of this plugin's effects on a clip (`effectId` without the plugin prefix). */
      addFx: (clipId: string, effectId: string, params?: Record<string, number | boolean | string>) =>
        useStore.getState().addClipFx(clipId, effectId.includes(":") ? effectId : own(effectId), params),
    },

    engine: {
      /**
       * A per-clip video effect.
       *  - `canvas(ctx, frame, params)` edits the clip's picture in the preview (ctx = a canvas of the clip's own size).
       *  - `ffmpeg(params, info)` returns ffmpeg filter(s) so the export matches; without it the effect is preview-only.
       * `params` declares the controls the inspector draws for it.
       */
      addVideoEffect(def: {
        id: string;
        name: string;
        params?: ParamDef[];
        canvas?: EffectItem["canvas"];
        ffmpeg?: EffectItem["ffmpeg"];
      }) {
        if (!def.canvas && !def.ffmpeg) throw new Error(_t("addVideoEffect: canvas 또는 ffmpeg 중 하나는 필요합니다"));
        const d = contribute("effects", {
          pluginId: pid,
          id: def.id,
          fullId: own(def.id),
          name: def.name,
          params: def.params ?? [],
          canvas: def.canvas && ((ctx, f, p) => def.canvas!(ctx, f, p)),
          ffmpeg: def.ffmpeg && ((p, i) => def.ffmpeg!(p, i)),
        });
        track(d);
        return d;
      },
      /** Draws on the preview canvas under / over everything (preview only — the export does not use it). */
      onBeforeDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: any }) => void) {
        const d = contribute("drawHooks", { pluginId: pid, phase: "before", fn });
        track(d);
        return d;
      },
      onAfterDraw(fn: (ctx: CanvasRenderingContext2D, info: { width: number; height: number; time: number; project: any }) => void) {
        const d = contribute("drawHooks", { pluginId: pid, phase: "after", fn });
        track(d);
        return d;
      },
    },

    events: {
      /**
       * "app:ready", "project:changed"(project), "playhead:changed"(seconds), "selection:changed"(clips),
       * "export:args"(ffmpegArgs, settings) → return a new array to change the ffmpeg command, "export:done"(path).
       */
      on(name: string, fn: (...a: any[]) => any) {
        const h: Handler = { pluginId: pid, fn };
        if (!handlers.has(name)) handlers.set(name, new Set());
        handlers.get(name)!.add(h);
        const d = () => void handlers.get(name)?.delete(h);
        track(d);
        return d;
      },
      emit: (name: string, ...args: unknown[]) => emit(name, ...args),
    },

    storage: {
      get: <T = unknown>(key: string, fallback?: T): T => {
        try {
          const raw = localStorage.getItem(ns(key));
          return raw == null ? (fallback as T) : (JSON.parse(raw) as T);
        } catch {
          return fallback as T;
        }
      },
      set: (key: string, value: unknown) => localStorage.setItem(ns(key), JSON.stringify(value)),
      remove: (key: string) => localStorage.removeItem(ns(key)),
    },

    fs: {
      readText: (path: string) => backend.readText(path),
      writeText: (path: string, text: string) => backend.writeText(path, text),
      exists: (path: string) => backend.pathExists(path),
      /** A file inside this plugin's own folder. */
      readPluginFile: (relPath: string) => {
        if (/(^|[\\/])\.\.([\\/]|$)/.test(relPath) || /^([a-z]:|[\\/])/i.test(relPath)) throw new Error(_t("플러그인 폴더 안의 상대 경로만 읽을 수 있습니다"));
        return backend.readText(join(info.dir, relPath));
      },
    },

    /** Escape hatch: the store, the Rust backend and Tauri's invoke, unrestricted. */
    internals: { useStore, backend, invoke },

    log: (...args: unknown[]) => {
      console.log(`[plugin:${pid}]`, ...args);
      if (inTauri) backend.appendLog(`${new Date().toISOString()} [plugin:${pid}] ${args.map(String).join(" ")}`).catch(() => {});
    },
  };
  return api;
}

/* ---------- loading ---------- */

async function importModule(code: string): Promise<any> {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(/* @vite-ignore */ url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function activateOne(info: PluginInfo) {
  if (active.has(info.id)) return;
  patchPlugin(info.id, { state: "loading", error: undefined });
  const disposers: (() => void)[] = [];
  const slot: Active = { disposers, entry: null };
  active.set(info.id, slot);
  try {
    const mod = await importModule(await backend.readText(info.mainPath));
    const entry = mod.default ?? mod;
    const activate = typeof entry?.activate === "function" ? entry.activate : typeof mod.activate === "function" ? mod.activate : typeof entry === "function" ? entry : null;
    if (!activate) throw new Error(_t("activate(api) 함수를 내보내야 합니다 (export default { activate(api) { … } })"));
    slot.entry = entry;
    const api = buildApi(info, await appVersion(), (d) => disposers.push(d));
    await activate.call(entry, api);
    patchPlugin(info.id, { state: "on" });
  } catch (e) {
    await deactivateOne(info.id);
    const msg = e instanceof Error ? e.message : String(e);
    patchPlugin(info.id, { state: "error", error: msg });
    logError(info.id, "activate", e);
  }
}

async function deactivateOne(id: string) {
  const a = active.get(id);
  if (!a) return;
  active.delete(id);
  try {
    await a.entry?.deactivate?.();
  } catch {
    /* a failing deactivate must not block cleanup */
  }
  for (const d of a.disposers.reverse()) {
    try {
      d();
    } catch {
      /* ignore */
    }
  }
  removeContributions(id);
  for (const set of handlers.values()) for (const h of [...set]) if (h.pluginId === id) set.delete(h);
}

function logError(pluginId: string, where: string, e: unknown) {
  const msg = e instanceof Error ? `${e.message}${e.stack ? `\n${e.stack}` : ""}` : String(e);
  console.error(`[plugin:${pluginId}] ${where}`, e);
  if (inTauri) backend.appendLog(`${new Date().toISOString()} [plugin:${pluginId}] ${where}: ${msg}`).catch(() => {});
}

async function scan(): Promise<PluginInfo[]> {
  if (!inTauri) return [];
  const entries = await backend.listPlugins(await extensionDir());
  const seen = new Set<string>();
  const out: PluginInfo[] = [];
  for (const e of entries) {
    let m: Record<string, unknown> = {};
    let error: string | undefined = e.error ?? undefined;
    try {
      m = JSON.parse(e.manifest.replace(/^﻿/, ""));
    } catch {
      if (!error) error = _t("plugin.json이 올바른 JSON이 아닙니다");
    }
    const id = String(m.id ?? e.folder);
    if (!error && !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) error = _t("id는 영문·숫자·-_. 만 쓸 수 있습니다: {0}", id);
    if (!error && seen.has(id)) error = _t("같은 id의 플러그인이 둘 이상 있습니다: {0}", id);
    seen.add(id);
    const apiVersion = Number(m.apiVersion ?? 1) || 1;
    if (!error && apiVersion > API_VERSION) error = _t("더 새로운 EZ EDIT가 필요한 플러그인입니다 (API {0}, 이 앱은 {1})", apiVersion, API_VERSION);
    out.push({
      id,
      name: String(m.name ?? id),
      version: String(m.version ?? "0.0.0"),
      description: String(m.description ?? ""),
      author: String(m.author ?? ""),
      apiVersion,
      folder: e.folder,
      dir: e.dir,
      mainPath: e.mainPath,
      stamp: e.stamp,
      state: error ? "error" : "off",
      error,
    });
  }
  return out;
}

/** Rescans the folder and starts every plugin the user switched on. */
async function refresh() {
  const infos = await scan();
  usePlugins.setState({ plugins: infos });
  const on = settings().pluginsOn;
  await Promise.all(infos.filter((p) => p.state === "off" && on.includes(p.id)).map((p) => activateOne(p)));
}

/** Re-reads the plugins folder for the list in Preferences without touching the plugins that are running. */
export async function rescanPlugins() {
  const infos = await scan();
  const cur = usePlugins.getState().plugins;
  usePlugins.setState({
    plugins: infos.map((i) => {
      const old = cur.find((p) => p.id === i.id);
      return active.has(i.id) && old ? { ...i, state: old.state, error: old.error } : i;
    }),
  });
  // a plugin the user switched on earlier that has only just appeared in the folder starts now
  const on = settings().pluginsOn;
  await Promise.all(
    usePlugins
      .getState()
      .plugins.filter((p) => p.state === "off" && on.includes(p.id) && !active.has(p.id))
      .map((p) => activateOne(p)),
  );
}

/** Stops all plugins, rescans the folder and starts the enabled ones again (also picks up edited code). */
export async function reloadPlugins() {
  for (const id of [...active.keys()]) await deactivateOne(id);
  await refresh();
  emit("app:ready");
}

export async function setPluginEnabled(id: string, on: boolean) {
  const cur = settings().pluginsOn;
  patchSettings({ pluginsOn: on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id) });
  const info = usePlugins.getState().plugins.find((p) => p.id === id);
  if (!info) return;
  if (on) {
    if (info.state === "off" || info.state === "error") {
      if (info.state === "error" && !info.mainPath) return;
      await activateOne({ ...info, state: "off" });
    }
  } else {
    await deactivateOne(id);
    patchPlugin(id, { state: info.error && info.state === "error" ? "error" : "off" });
  }
}

export async function removePlugin(p: PluginInfo) {
  await setPluginEnabled(p.id, false);
  await backend.deletePlugin(await extensionDir(), p.folder);
  await rescanPlugins();
}

/* ---------- scaffolding ---------- */

/** Writes the developer guide and the type declarations next to the plugins, so an AI assistant can read them. */
export async function writePluginGuides(dir?: string) {
  const d = dir ?? (await extensionDir());
  await backend.writeText(join(d, "PLUGIN_GUIDE.md"), docFor(guideFiles, guideMd, ".md"));
  await backend.writeText(join(d, "ezedit-plugin.d.ts"), docFor(typesFiles, typesDts, ".d.ts"));
  return d;
}

/** Creates `<plugins>/<id>/` with a working example plugin. Returns its id and folder. */
export async function createPluginTemplate(name: string) {
  const dir = await extensionDir();
  await backend.makeDir(dir);
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-plugin";
  let id = base;
  for (let n = 2; await backend.pathExists(join(dir, id)); n++) id = `${base}-${n}`;
  const folder = join(dir, id);
  await backend.makeDir(folder);
  await backend.writeText(join(folder, "plugin.json"), templateManifest(id, name.trim() || id));
  await backend.writeText(join(folder, "index.js"), templateIndex(name.trim() || id));
  await writePluginGuides(dir);
  return { id, dir: folder };
}

/* ---------- start ---------- */

let started = false;
let lastStamps: Map<string, number> | null = null;

/** Called once at app start: wires errors and events, loads the enabled plugins, optionally watches files. */
export async function startPluginHost() {
  if (started) return;
  started = true;

  setErrorReporter((pid, where, e) => {
    logError(pid, where, e);
    const name = usePlugins.getState().plugins.find((p) => p.id === pid)?.name ?? pid;
    useStore.getState().notify(_t("플러그인 “{0}” 오류 ({1}): {2}", name, where, e instanceof Error ? e.message : String(e)), "error");
  });

  useStore.subscribe((s, prev) => {
    if (s.project !== prev.project && hasHandlers("project:changed")) emit("project:changed", s.project);
    if (s.playhead !== prev.playhead && hasHandlers("playhead:changed")) emit("playhead:changed", s.playhead);
    if (s.selectedIds !== prev.selectedIds && hasHandlers("selection:changed")) {
      emit("selection:changed", s.project.clips.filter((c) => s.selectedIds.includes(c.id)));
    }
  });

  await refresh();
  emit("app:ready");

  // developer mode: reload when a plugin's manifest or entry script changes on disk
  if (inTauri) {
    setInterval(async () => {
      if (!settings().pluginDev) return;
      try {
        const entries = await backend.listPlugins(await extensionDir());
        const next = new Map(entries.map((e) => [e.dir, e.stamp] as const));
        const prev = lastStamps;
        lastStamps = next;
        const changed = !!prev && (prev.size !== next.size || [...next].some(([k, v]) => prev.get(k) !== v));
        if (changed) {
          await reloadPlugins();
          useStore.getState().notify(_t("플러그인을 다시 불러왔습니다"));
        }
      } catch {
        /* folder unreadable: try again next tick */
      }
    }, 1500);
  }
}
