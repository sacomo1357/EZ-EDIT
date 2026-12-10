/**
 * UI translations. Every language is one file in /lang (ko.json, en.json, ...):
 *
 *   { "name": "English", "strings": { "<Korean source text>": "<translation>" } }
 *
 * The Korean source text is the key, so a missing translation falls back to the Korean original.
 * Dropping a new <code>.json file into /lang adds a language to the picker in Preferences.
 * Placeholders are positional: "{0}", "{1}" … (see _t).
 */

import { RUST_MESSAGES } from "./rustMessages";

interface Catalog {
  name: string;
  strings: Record<string, string>;
}

const files = import.meta.glob<Catalog>("/lang/*.json", { eager: true, import: "default" });

const catalogs: Record<string, Catalog> = {};
for (const [path, cat] of Object.entries(files)) {
  const code = path.replace(/^.*\//, "").replace(/\.json$/, "");
  catalogs[code] = cat;
}

const KEY = "ez-lang";
const SOURCE = "ko";

export const LANGS: { code: string; name: string }[] = Object.entries(catalogs)
  .map(([code, c]) => ({ code, name: c.name || code }))
  .sort((a, b) => (a.code === SOURCE ? -1 : b.code === SOURCE ? 1 : a.code.localeCompare(b.code)));

function detect(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && catalogs[saved]) return saved;
  } catch {
    /* storage unavailable */
  }
  const nav = (typeof navigator !== "undefined" ? navigator.language : SOURCE).toLowerCase();
  if (catalogs[nav]) return nav;
  const short = nav.split("-")[0];
  return catalogs[short] ? short : SOURCE;
}

/** Language in use. Chosen once at start-up: changing it reloads the app (see setLang). */
export const lang = detect();
const dict = catalogs[lang]?.strings ?? {};

if (typeof document !== "undefined") document.documentElement.lang = lang;

/**
 * Translates a UI string. `key` is the Korean source text; "{0}", "{1}" … are replaced by the
 * extra arguments, so translators can move them around: `_t("자막 {0}개", n)`.
 */
export function _t(key: string, ...args: unknown[]): string {
  const msg = dict[key] ?? key;
  return args.length ? msg.replace(/\{(\d+)\}/g, (m, i) => (i < args.length ? String(args[i]) : m)) : msg;
}

/** Saves the language and reloads, so every label (including module-level ones) is rebuilt. */
export function setLang(code: string) {
  if (code === lang || !catalogs[code]) return;
  try {
    localStorage.setItem(KEY, code);
  } catch {
    /* storage unavailable */
  }
  location.reload();
}

let rustPatterns: { key: string; re: RegExp }[] | null = null;

/**
 * Translates a message that came from the Rust side (an error string or a plugin error). Those are
 * Korean source texts, some with a dynamic tail ("…: {0}"), so they are matched against RUST_MESSAGES.
 * Anything unknown is returned as is.
 */
export function _tm(msg: string): string {
  if (!msg) return msg;
  rustPatterns ??= RUST_MESSAGES.map((key) => ({
    key,
    re: new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{\d+\\\}/g, "([\\s\\S]*)") + "$"),
  }));
  for (const p of rustPatterns) {
    const m = p.re.exec(msg);
    if (m) return _t(p.key, ...m.slice(1));
  }
  return msg;
}
