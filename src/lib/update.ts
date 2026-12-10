import { create } from "zustand";
import { getVersion } from "@tauri-apps/api/app";
import { inTauri } from "./backend";
import { settings } from "./settings";
import { _t } from "./i18n";

/** GitHub repository whose releases (tags) tell whether a newer EZ EDIT exists. */
export const REPO = "sacomo1357/EZ-EDIT";
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;

export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "latest"; checkedAt: number }
  | { state: "available"; version: string; tag: string; url: string; notes: string; checkedAt: number }
  | { state: "none"; checkedAt: number }
  | { state: "error"; message: string };

export const useUpdate = create<{ status: UpdateState; version: string }>()(() => ({ status: { state: "idle" }, version: "" }));

const set = (status: UpdateState) => useUpdate.setState({ status });

/** Running version (from the Tauri bundle). */
export async function appVersion(): Promise<string> {
  const cached = useUpdate.getState().version;
  if (cached) return cached;
  let v = "0.0.0";
  if (inTauri) {
    try {
      v = await getVersion();
    } catch {
      /* keep 0.0.0 */
    }
  }
  useUpdate.setState({ version: v });
  return v;
}

/** "v1.2.3", "ez-edit-1.2.3" or "1.2" → [1, 2, 3]; null when the tag has no version in it. */
export function parseVersion(tag: string): number[] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** True when `a` is a higher version than `b`. */
export function isNewer(a: number[], b: number[]) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

interface GhRelease {
  tag_name: string;
  name?: string;
  html_url: string;
  body?: string;
  draft: boolean;
  prerelease: boolean;
}

const LAST_KEY = "ez-update-checked";

/**
 * Reads the repository's releases from the GitHub API and compares the newest release tag with the running version.
 * A private repository (or one without releases) answers 404 / an empty list — shown as such, never as "up to date".
 * `manual` ignores the once-per-6-hours throttle of the automatic check.
 */
export async function checkForUpdate(manual = false): Promise<void> {
  if (!inTauri) return;
  if (!manual) {
    if (!settings().updateCheck) return;
    const last = Number(localStorage.getItem(LAST_KEY) ?? 0);
    if (Date.now() - last < 6 * 3600_000) return;
  }
  if (useUpdate.getState().status.state === "checking") return;
  set({ state: "checking" });
  try {
    const current = parseVersion(await appVersion());
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (res.status === 404) {
      set({ state: "error", message: _t("릴리즈를 읽을 수 없습니다. 저장소가 비공개이거나 아직 공개되지 않았습니다.") });
      return;
    }
    if (res.status === 403 || res.status === 429) {
      set({ state: "error", message: _t("GitHub 요청 한도에 도달했습니다. 잠시 후 다시 확인해 주세요.") });
      return;
    }
    if (!res.ok) {
      set({ state: "error", message: _t("GitHub 응답 오류 ({0})", res.status) });
      return;
    }
    localStorage.setItem(LAST_KEY, String(Date.now()));
    const list = ((await res.json()) as GhRelease[]).filter((r) => !r.draft && !r.prerelease);
    // the highest version tag, not merely the most recently published one
    let best: { r: GhRelease; v: number[] } | null = null;
    for (const r of list) {
      const v = parseVersion(r.tag_name);
      if (v && (!best || isNewer(v, best.v))) best = { r, v };
    }
    const checkedAt = Date.now();
    if (!best) return set({ state: "none", checkedAt });
    if (current && isNewer(best.v, current)) {
      set({
        state: "available",
        version: best.v.join("."),
        tag: best.r.tag_name,
        url: best.r.html_url,
        notes: (best.r.body ?? "").trim().slice(0, 800),
        checkedAt,
      });
    } else set({ state: "latest", checkedAt });
  } catch (e) {
    set({ state: "error", message: _t("업데이트를 확인하지 못했습니다 ({0})", e instanceof Error ? e.message : String(e)) });
  }
}
