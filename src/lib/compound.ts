import { current, isDraft } from "immer";
import type { Clip, Project, Track } from "../types";
import { uid } from "./time";
import { shiftKeyframes } from "./keyframes";
import {
  clipEnd,
  findFreeTrack,
  getMedia,
  inAfterLeftTrim,
  inAfterRightTrim,
  newClip,
  overlaps,
} from "./project";
import { prevAdjacent } from "./transitions";
import { _t } from "./i18n";

/**
 * Compound clips: a group of clips that behaves like one clip.
 *
 * The grouped clips live in `clip.compound` (their own tracks + clips, times relative to the compound's zero).
 * Everything that handles a timeline (preview, export, transitions, hit tests) works on the content by treating
 * it as a project of its own, see `innerProject()`. Inner clips get ids prefixed with the compound's id so the
 * same content in two compounds (split, copy/paste) never shares a media element or an export input.
 */

const ID_SEP = ".";
/** Inner time stays this far inside the window so the last frame still belongs to the last clip. */
const EDGE = 1e-4;

interface Inner {
  tracks: Track[];
  clips: Clip[];
}

const innerMemo = new WeakMap<Clip, Inner>();
const projectMemo = new WeakMap<Clip, { p: Project; inner: Project }>();

/** The content of a compound clip with ids made unique to this compound (stable per clip object). */
export function innerOf(c: Clip): Inner {
  const hit = innerMemo.get(c);
  if (hit) return hit;
  const pre = c.id + ID_SEP;
  const clips = (c.compound?.clips ?? []).map((x) => ({
    ...x,
    id: pre + x.id,
    ...(x.linkedVideoId ? { linkedVideoId: pre + x.linkedVideoId } : {}),
  }));
  const out = { tracks: c.compound?.tracks ?? [], clips };
  innerMemo.set(c, out);
  return out;
}

/** The compound's content as a project (same canvas, fps and media), cached while the project is unchanged. */
export function innerProject(p: Project, c: Clip): Project {
  const hit = projectMemo.get(c);
  if (hit && hit.p === p) return hit.inner;
  const i = innerOf(c);
  const inner: Project = { ...p, tracks: i.tracks, clips: i.clips, markers: undefined };
  projectMemo.set(c, { p, inner });
  return inner;
}

/** Content time shown at project time t (held on the first / last frame outside the clip, e.g. in transition handles). */
export function innerTime(c: Clip, t: number) {
  return Math.min(c.in + c.duration - EDGE, Math.max(c.in, t - c.start + c.in));
}

/** True when the compound (or anything nested in it) carries sound. */
export function compoundHasAudio(p: Project, c: Clip): boolean {
  const ip = innerProject(p, c);
  return ip.clips.some((x) => {
    if (x.disabled) return false;
    if (x.type === "compound") return compoundHasAudio(ip, x);
    const m = getMedia(p, x.mediaId);
    if (!m?.hasAudio) return false;
    return x.type === "audio" || (x.type === "video" && !x.audioDetached);
  });
}

/** Ids of every media item used on the timeline, compound content included. */
export function usedMediaIds(clips: Clip[], into = new Set<string>()) {
  for (const c of clips) {
    if (c.mediaId) into.add(c.mediaId);
    if (c.compound) usedMediaIds(c.compound.clips, into);
  }
  return into;
}

/** Removes every clip using media `id`, inside compounds too (call on a draft). */
export function dropMediaClips(clips: Clip[], id: string): Clip[] {
  for (const c of clips) if (c.compound) c.compound.clips = dropMediaClips(c.compound.clips, id);
  return clips.filter((c) => c.mediaId !== id);
}

const plain = <T>(v: T): T => structuredClone(isDraft(v) ? current(v) : v);

/**
 * Groups clips into one compound clip (call on a draft). The compound lands on the lowest picked picture
 * track when it has room, otherwise on a free overlay track. Returns the new clip's id.
 */
export function buildCompound(p: Project, ids: string[]): string | null {
  const lockedIds = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));
  const picked = p.clips.filter((c) => ids.includes(c.id) && !lockedIds.has(c.trackId));
  if (!picked.length) return null;
  const t0 = Math.min(...picked.map((c) => c.start));
  const t1 = Math.max(...picked.map(clipEnd));
  const pickedIds = new Set(picked.map((c) => c.id));

  const tracks = p.tracks.filter((t) => picked.some((c) => c.trackId === t.id)).map((t) => ({ ...plain(t), locked: false }));
  const clips = picked.map((c) => {
    const x = plain(c);
    // a transition only survives when the clip it comes from is grouped too
    const prev = c.transIn ? prevAdjacent(p, c) : undefined;
    if (x.transIn && !(prev && pickedIds.has(prev.id))) delete x.transIn;
    if (x.linkedVideoId && !pickedIds.has(x.linkedVideoId)) delete x.linkedVideoId;
    x.start = Math.max(0, x.start - t0);
    return x;
  });

  const home = p.tracks.find((t) => t.kind !== "audio" && !t.locked && picked.some((c) => c.trackId === t.id));
  p.clips = p.clips.filter((c) => !pickedIds.has(c.id));
  const dur = t1 - t0;
  const track = home && !overlaps(p, home.id, t0, dur) ? home : findFreeTrack(p, "overlay", t0, dur);

  const comp = newClip("compound", track.id, t0, dur);
  comp.compound = { tracks, clips };
  comp.name = picked.length === 1 ? _t("{0} (컴파운드)", picked[0].name ?? _t("클립")) : _t("컴파운드 클립 ({0})", picked.length);
  p.clips.push(comp);
  return comp.id;
}

/**
 * Puts a compound's clips back on the timeline as separate clips (call on a draft). Only the part inside the
 * compound's window comes back; the compound's own effects, transform and volume are dropped.
 * Returns the ids of the restored clips.
 */
export function breakCompound(p: Project, id: string): string[] {
  const comp = p.clips.find((c) => c.id === id);
  if (!comp?.compound) return [];
  const content = plain(comp.compound);
  const lo = comp.in;
  const hi = comp.in + comp.duration;
  const dt = comp.start - comp.in;
  p.clips = p.clips.filter((c) => c.id !== id);

  const rename = new Map<string, string>();
  const out: Clip[] = [];
  for (const x of content.clips) {
    const s = x.start;
    const e = x.start + x.duration;
    if (e <= lo + 1e-4 || s >= hi - 1e-4) continue;
    // cut to the window the compound showed
    if (s < lo) {
      const d = lo - s;
      if (x.type === "video" || x.type === "audio" || x.type === "compound") x.in = inAfterLeftTrim(x, d);
      shiftKeyframes(x, d);
      x.duration -= d;
      x.start = lo;
    }
    if (x.start + x.duration > hi) {
      const nd = hi - x.start;
      if (x.type === "video" || x.type === "audio" || x.type === "compound") x.in = inAfterRightTrim(x, nd);
      x.duration = nd;
    }
    x.audio.fadeIn = Math.min(x.audio.fadeIn, x.duration);
    x.audio.fadeOut = Math.min(x.audio.fadeOut, x.duration);
    const nid = uid("c_");
    rename.set(x.id, nid);
    x.id = nid;
    x.start += dt;
    out.push(x);
  }

  // inner tracks map onto project tracks of the same id when they still exist and have room, else a free one;
  // clips that shared an inner track try to stay together
  const placed: Clip[] = [];
  const homeOf = new Map<string, string>();
  const fits = (tid: string, x: Clip) =>
    !overlaps(p, tid, x.start, x.duration) &&
    !placed.some((o) => o.trackId === tid && x.start < clipEnd(o) - 1e-4 && x.start + x.duration > o.start + 1e-4);
  for (const x of out) {
    const innerId = x.trackId;
    const kind = content.tracks.find((t) => t.id === innerId)?.kind ?? (x.type === "audio" ? "audio" : "overlay");
    const usable = (tid?: string) => {
      const t = tid ? p.tracks.find((y) => y.id === tid) : undefined;
      return t && !t.locked && t.kind === kind && fits(t.id, x) ? t : undefined;
    };
    const target =
      usable(homeOf.get(innerId)) ??
      usable(innerId) ??
      p.tracks.find((t) => t.kind === (kind === "main" ? "overlay" : kind) && usable(t.id)) ??
      findFreeTrack({ ...p, clips: [...p.clips, ...placed] } as Project, kind === "main" ? "overlay" : kind, x.start, x.duration);
    homeOf.set(innerId, target.id);
    x.trackId = target.id;
    if (x.linkedVideoId) {
      const m = rename.get(x.linkedVideoId);
      if (m) x.linkedVideoId = m;
      else delete x.linkedVideoId;
    }
    placed.push(x);
  }
  p.clips.push(...placed);
  return placed.map((c) => c.id);
}
