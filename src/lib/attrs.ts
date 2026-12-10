import type { Clip, KfProp } from "../types";
import { takesColor } from "./color";
import { COLOR_KF_PROPS } from "./keyframes";
import { uid } from "./time";
import { _t } from "./i18n";

/** Groups of clip properties that can be copied from one clip and pasted selectively onto others. */
export type AttrGroup = "transform" | "blend" | "motionBlur" | "anim" | "mask" | "chroma" | "color" | "filter" | "audio" | "text";

export const ATTR_GROUPS: AttrGroup[] = ["transform", "blend", "motionBlur", "anim", "mask", "chroma", "color", "filter", "audio", "text"];

export const ATTR_LABEL: Record<AttrGroup, string> = {
  transform: _t("변형 (위치·크기·회전·불투명도)"),
  blend: _t("혼합 모드"),
  motionBlur: _t("모션 블러"),
  anim: _t("애니메이션 프리셋"),
  mask: _t("마스크"),
  chroma: _t("크로마키"),
  color: _t("색보정 · LUT"),
  filter: _t("필터"),
  audio: _t("오디오 (볼륨·페이드)"),
  text: _t("텍스트 스타일 (글꼴·색·외곽선·배경·곡선)"),
};

const KEYS: Record<AttrGroup, KfProp[]> = {
  transform: ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"],
  blend: [],
  motionBlur: [],
  anim: [],
  mask: ["maskX", "maskY", "maskW", "maskH", "maskRot", "maskFeather"],
  chroma: [],
  color: COLOR_KF_PROPS,
  filter: [],
  audio: ["volumeDb"],
  text: [],
};

type Keys = NonNullable<Clip["keyframes"]>;

/** What was copied: a deep copy of each group's data (only the groups the source clip actually has). */
export interface AttrSnapshot {
  sourceName: string;
  groups: Partial<Record<AttrGroup, { data: unknown; keys: Keys }>>;
}

const visual = (c: Clip) => c.type === "video" || c.type === "image" || c.type === "text" || c.type === "compound";

/** Can this clip take the group at all? */
export function groupApplies(c: Clip, g: AttrGroup): boolean {
  switch (g) {
    case "transform":
    case "blend":
    case "motionBlur":
      return visual(c);
    case "anim":
      return c.type !== "audio" && c.type !== "adjustment";
    case "mask":
      return visual(c);
    case "chroma":
      return c.type === "video" || c.type === "image" || c.type === "compound";
    case "color":
    case "filter":
      return takesColor(c);
    case "audio":
      return c.type === "video" || c.type === "audio" || c.type === "compound";
    case "text":
      return c.type === "text";
  }
}

function pickKeys(c: Clip, props: KfProp[]): Keys {
  const out: Keys = {};
  for (const p of props) if (c.keyframes?.[p]?.length) out[p] = structuredClone(c.keyframes[p]);
  return out;
}

/** Copies every group the clip has data for. */
export function snapshotAttrs(c: Clip): AttrSnapshot {
  const groups: AttrSnapshot["groups"] = {};
  const put = (g: AttrGroup, data: unknown) => {
    if (groupApplies(c, g)) groups[g] = { data: structuredClone(data), keys: pickKeys(c, KEYS[g]) };
  };
  put("transform", c.transform);
  put("blend", c.blend ?? "normal");
  if (c.motionBlur) put("motionBlur", c.motionBlur);
  else if (groupApplies(c, "motionBlur")) put("motionBlur", null);
  if (c.anim) put("anim", c.anim);
  else if (groupApplies(c, "anim")) put("anim", null);
  if (c.mask) put("mask", c.mask);
  if (c.chroma) put("chroma", c.chroma);
  if (c.color) put("color", c.color);
  else if (takesColor(c)) put("color", null);
  if (c.filter) put("filter", c.filter);
  else if (takesColor(c)) put("filter", null);
  put("audio", c.audio);
  if (c.text) {
    const { text: _text, ...style } = c.text;
    put("text", style);
  }
  return { sourceName: c.name ?? "", groups };
}

/** Groups of the snapshot that `dst` can actually receive. */
export function pasteableGroups(snap: AttrSnapshot, dst: Clip[]): AttrGroup[] {
  return ATTR_GROUPS.filter((g) => snap.groups[g] && dst.some((c) => groupApplies(c, g)));
}

/** Writes the chosen groups onto `dst` (mutates it — call inside a store recipe). Returns whether anything changed. */
export function applyAttrs(dst: Clip, snap: AttrSnapshot, groups: AttrGroup[]): boolean {
  let changed = false;
  for (const g of groups) {
    const entry = snap.groups[g];
    if (!entry || !groupApplies(dst, g)) continue;
    const data = structuredClone(entry.data) as never;
    switch (g) {
      case "transform":
        dst.transform = { ...dst.transform, ...(data as Clip["transform"]) };
        break;
      case "blend":
        dst.blend = data === "normal" ? undefined : (data as Clip["blend"]);
        break;
      case "motionBlur":
        dst.motionBlur = data ?? undefined;
        break;
      case "anim":
        dst.anim = data ?? undefined;
        break;
      case "mask":
        dst.mask = data;
        break;
      case "chroma":
        dst.chroma = data;
        break;
      case "color":
        dst.color = data ?? undefined;
        break;
      case "filter":
        dst.filter = data ?? undefined;
        break;
      case "audio":
        dst.audio = { ...dst.audio, ...(data as Clip["audio"]) };
        break;
      case "text":
        if (dst.text) dst.text = { ...dst.text, ...(data as object) };
        break;
    }
    // keyframes of this group replace the clip's own; keys beyond the clip's length are dropped
    const keyProps = KEYS[g];
    if (keyProps.length) {
      const next: Keys = { ...(dst.keyframes ?? {}) };
      for (const p of keyProps) {
        const ks = entry.keys[p]?.filter((k) => k.t <= dst.duration + 1e-6);
        if (ks?.length) next[p] = ks.map((k) => ({ ...k, id: uid("k_") }));
        else delete next[p];
      }
      dst.keyframes = Object.keys(next).length ? next : undefined;
    }
    changed = true;
  }
  return changed;
}
