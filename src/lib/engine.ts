import { useStore } from "../store";
import type { Clip, MediaItem, Project } from "../types";
import { fileUrl } from "./backend";
import { getMedia, hasCurve, isReverse, projectDuration, sourceTime, speedOf } from "./project";
import { drawFrame, visibleClipsAt } from "./render";
import { dbToGain, snapFrame } from "./time";
import { propAt } from "./keyframes";
import { clipHandles } from "./transitions";
import { attachMeter, detachMeter, resumeMeter } from "./meter";
import { innerProject, innerTime } from "./compound";
import { ensureScrub } from "./actions";
import { endStepAudioFrame, playStepAudio, preloadStepAudio, stopAllStepAudio } from "./stepAudio";

/** State handed down while syncing a (possibly nested) list of clips. */
interface SyncCtx {
  playing: boolean;
  reverse: boolean;
  rate: number;
  /** the enclosing compound is not on screen: nothing in here plays */
  off: boolean;
  /** ...but it is about to start, so the first frames should be loaded */
  preroll: boolean;
  /** enclosing compound / track is muted, or the compound is showing a handle */
  muted: boolean;
  /** product of the enclosing compounds' volumes */
  gain: number;
}

/** Longest we keep showing the previous frame while waiting for a seek (avoids a frozen preview). */
const MAX_HOLD_MS = 600;
/** Width of the per-clip "last frame" copy shown while a video is seeking. */
const FRAME_CACHE_W = 960;

/**
 * Real-time preview: drives one media element per timeline clip, keeps them in sync with the
 * playhead clock, and composites visible clips onto the canvas every animation frame.
 */
export class PreviewEngine {
  private videos = new Map<string, HTMLVideoElement>();
  private audios = new Map<string, HTMLAudioElement>();
  private images = new Map<string, HTMLImageElement>();
  private raf = 0;
  private clockBase = 0;
  private clockStart = 0;
  private wasPlaying = false;
  private lastT = -1;
  private hasDrawn = false;
  private lastRate = 1;
  private lastFrames = new Map<string, { canvas: HTMLCanvasElement; time: number }>();
  private stallSince = 0;

  constructor(private canvas: HTMLCanvasElement) {}

  start() {
    this.raf = requestAnimationFrame(this.tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    stopAllStepAudio();
    for (const el of [...this.videos.values(), ...this.audios.values()]) {
      el.pause();
      detachMeter(el);
      el.removeAttribute("src");
      el.load();
    }
    this.videos.clear();
    this.audios.clear();
  }

  private tick = (now: number) => {
    const s = useStore.getState();
    const p = s.project;
    let t = s.playhead;
    let playing = s.playing;

    const rate = s.rate || 1;
    if (playing) {
      // rebase the clock on start, external seeks, and shuttle speed changes
      if (!this.wasPlaying || Math.abs(t - this.lastT) > 0.05 || rate !== this.lastRate) {
        this.clockBase = t;
        this.clockStart = now;
      }
      t = this.clockBase + ((now - this.clockStart) / 1000) * rate;
      const end = projectDuration(p);
      // stop at the end, or at 0 only when running backwards (forward play starts at exactly 0)
      if (t >= end || (rate < 0 && t <= 0)) {
        t = Math.min(end, Math.max(0, t));
        playing = false;
        useStore.setState({ playing: false, playhead: t, rate: 1 });
      } else {
        useStore.setState({ playhead: t });
      }
      this.lastT = t;
    }
    this.lastRate = rate;
    if (this.wasPlaying && !playing) {
      // just paused: land exactly on a frame so the paused seek happens once, to a stable target
      t = snapFrame(t, p.fps);
      useStore.setState({ playhead: t });
    }
    if (playing && !this.wasPlaying) resumeMeter();
    this.wasPlaying = playing;

    let resized = false;
    if (this.canvas.width !== p.width || this.canvas.height !== p.height) {
      this.canvas.width = p.width;
      this.canvas.height = p.height;
      resized = true;
    }
    // hover scrubbing previews the time under the pointer without moving the playhead
    if (!playing && s.hoverScrub && s.hoverTime != null) t = s.hoverTime;
    this.sync(p, t, playing, rate);

    // While a visible video is seeking/decoding it has no frame to show. Redrawing then would paint
    // black over the picture (the flicker on pause/scrub), so keep the previous frame on screen instead.
    if (!resized && this.hasDrawn && this.anyVideoStalled(p, t)) {
      if (!this.stallSince) this.stallSince = now;
      if (now - this.stallSince < MAX_HOLD_MS) {
        this.raf = requestAnimationFrame(this.tick);
        return;
      }
    } else {
      this.stallSince = 0;
    }

    const ctx = this.canvas.getContext("2d");
    if (ctx) {
      drawFrame(ctx, p, t, (c) => this.source(p, c));
      this.hasDrawn = true;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  /**
   * Keeps a reduced-size copy of each video's latest frame. Only refreshed when the frame time
   * changes, and capped at FRAME_CACHE_W wide so the copy stays cheap during playback.
   */
  private rememberFrame(clipId: string, v: HTMLVideoElement) {
    let f = this.lastFrames.get(clipId);
    if (f && Math.abs(f.time - v.currentTime) < 1e-3) return;
    const k = Math.min(1, FRAME_CACHE_W / (v.videoWidth || FRAME_CACHE_W));
    const w = Math.max(1, Math.round((v.videoWidth || 16) * k));
    const h = Math.max(1, Math.round((v.videoHeight || 9) * k));
    if (!f) {
      f = { canvas: document.createElement("canvas"), time: -1 };
      this.lastFrames.set(clipId, f);
    }
    if (f.canvas.width !== w || f.canvas.height !== h) {
      f.canvas.width = w;
      f.canvas.height = h;
    }
    try {
      f.canvas.getContext("2d")!.drawImage(v, 0, 0, w, h);
      f.time = v.currentTime;
      f.canvas.dataset.t = String(f.time);
    } catch {
      /* frame not decodable yet */
    }
  }

  private anyVideoStalled(p: Project, t: number) {
    for (const c of visibleClipsAt(p, t)) {
      if (c.type !== "video") continue;
      const v = this.videos.get(c.id);
      // with a cached frame we can keep drawing (overlays stay live); only hold when there's none
      if (v && (v.seeking || v.readyState < 2) && !this.lastFrames.has(c.id)) return true;
    }
    return false;
  }

  /** File the preview plays for a media item: its proxy in proxy mode, otherwise the original. */
  private mediaPath(m: MediaItem) {
    return m.kind === "video" && m.proxy && useStore.getState().proxyMode ? m.proxy : m.path;
  }

  /** Clips a media element can't play forward (reverse, ramps, beyond 16x / below 1/16x) are stepped by seeking. */
  private stepped(c: Clip) {
    const r = speedOf(c);
    return c.type === "video" && (isReverse(c) || hasCurve(c) || r > 16 || (r > 0 && r < 0.0625));
  }

  private element(c: Clip, m: MediaItem, playing: boolean): HTMLMediaElement {
    if (c.type === "video") {
      let v = this.videos.get(c.id);
      // while playing, stepped clips seek through the all-intra scrub copy (instant seeks); paused, the
      // full-quality file is shown. The copy is built the first time such a clip is on the timeline.
      if (this.stepped(c) && !m.offline) void ensureScrub(m);
      const src = this.stepped(c) && playing && m.scrub ? m.scrub : this.mediaPath(m);
      if (!v || v.dataset.path !== src) {
        if (v) {
          v.pause();
          detachMeter(v);
        }
        v = document.createElement("video");
        // CORS-enabled (the asset protocol answers with Access-Control-Allow-Origin) so the chroma key
        // may read the frame's pixels without tainting the canvas
        v.crossOrigin = "anonymous";
        v.preload = "auto";
        v.playsInline = true;
        v.dataset.path = src;
        v.src = fileUrl(src);
        // keep every frame a seek lands on: the next seek is issued before the frame would otherwise be drawn
        const el = v;
        const id = c.id;
        el.addEventListener("seeked", () => this.rememberFrame(id, el));
        attachMeter(v);
        this.videos.set(c.id, v);
      }
      return v;
    }
    let a = this.audios.get(c.id);
    if (!a || a.dataset.path !== m.path) {
      if (a) {
        a.pause();
        detachMeter(a);
      }
      a = new Audio();
      // same-origin policy: the meter's audio graph needs CORS-readable media (the asset protocol sends it)
      a.crossOrigin = "anonymous";
      a.preload = "auto";
      a.dataset.path = m.path;
      a.src = fileUrl(m.path);
      attachMeter(a);
      this.audios.set(c.id, a);
    }
    return a;
  }

  private sync(p: Project, t: number, playingIn: boolean, rate: number) {
    // reverse shuttle (J) can't use media playback: elements are stepped by seeking, silently
    const reverse = playingIn && rate < 0;
    const playing = playingIn && !reverse;
    const live = new Set<string>();
    this.syncClips(p, t, { playing, reverse, rate, off: false, preroll: false, muted: false, gain: 1 }, live);
    endStepAudioFrame();
    for (const [id, el] of [...this.videos, ...this.audios]) {
      if (!live.has(id)) {
        el.pause();
        detachMeter(el);
        el.removeAttribute("src");
        el.load();
        this.videos.delete(id);
        this.audios.delete(id);
        this.lastFrames.delete(id);
      }
    }
  }

  /** A compound clip: its content is synced at the content time, with the compound's volume / mute on top. */
  private syncCompound(p: Project, c: Clip, t: number, ctx: SyncCtx, live: Set<string>) {
    const track = p.tracks.find((x) => x.id === c.trackId);
    const { pre, post } = clipHandles(p, c);
    const from = c.start - pre;
    const active = t >= from && t < c.start + c.duration + post;
    const u = t - c.start;
    let gain = dbToGain(propAt(c, "volumeDb", u));
    if (c.audio.fadeIn > 0 && u < c.audio.fadeIn) gain *= Math.max(0, u) / c.audio.fadeIn;
    const rem = c.duration - u;
    if (c.audio.fadeOut > 0 && rem < c.audio.fadeOut) gain *= Math.max(0, rem) / c.audio.fadeOut;
    const off = ctx.off || !active || !!c.disabled;
    this.syncClips(
      innerProject(p, c),
      innerTime(c, t),
      {
        ...ctx,
        off,
        // content that is about to start gets its first frames ready
        preroll: ctx.preroll || (!ctx.off && !c.disabled && t < from && from - t < 1.5),
        muted: ctx.muted || u < 0 || u >= c.duration || !!c.disabled || !!track?.muted,
        gain: ctx.gain * gain,
      },
      live,
    );
  }

  private syncClips(p: Project, t: number, ctx: SyncCtx, live: Set<string>) {
    const { playing, reverse, rate } = ctx;
    const tolerance = 0.5 / p.fps;
    for (const c of p.clips) {
      if (c.type === "compound") {
        this.syncCompound(p, c, t, ctx, live);
        continue;
      }
      if (c.type !== "video" && c.type !== "audio") continue;
      const m = getMedia(p, c.mediaId);
      if (!m || m.offline) continue;
      const track = p.tracks.find((x) => x.id === c.trackId);
      live.add(c.id);
      const el = this.element(c, m, playing);
      // video clips in a transition are shown past their edges (handles); audio never is
      const { pre, post } = c.type === "video" ? clipHandles(p, c) : { pre: 0, post: 0 };
      const from = c.start - pre;
      const raw = sourceTime(c, t - c.start);
      const clampSrc = (x: number) => Math.min(Math.max(0, m.duration - 0.5 / p.fps), Math.max(0, x));
      // outside the source the picture holds on its first / last frame
      const local = clampSrc(raw);
      const frozen = Math.abs(local - raw) > 1e-6;
      const clipRate = speedOf(c);
      if (m.hasAudio && (isReverse(c) || hasCurve(c) || clipRate > 16 || (clipRate > 0 && clipRate < 0.0625))) preloadStepAudio(m);
      const inHandle = t < c.start || t >= c.start + c.duration;
      const within = t >= from && t < c.start + c.duration + post;
      const active = !ctx.off && within;

      if (!active) {
        if (!el.paused) el.pause();
        // pre-roll so the first frame is ready when the clip starts
        const first = clampSrc(sourceTime(c, -pre));
        const target = ctx.preroll && within ? local : t < from && from - t < 1.5 ? first : null;
        if (target != null && !el.seeking && Math.abs(el.currentTime - target) > 0.05) el.currentTime = target;
        continue;
      }

      const u = t - c.start;
      let gain = dbToGain(propAt(c, "volumeDb", t - c.start)) * ctx.gain;
      if (c.audio.fadeIn > 0 && u < c.audio.fadeIn) gain *= u / c.audio.fadeIn;
      const rem = c.duration - u;
      if (c.audio.fadeOut > 0 && rem < c.audio.fadeOut) gain *= rem / c.audio.fadeOut;
      // the browser plays media forward at 1/16x..16x; anything else (reversed, freeze, very fast or slow
      // clips) is followed by seeking, silently
      const mediaRate = (playing ? rate : 1) * clipRate;
      const direct = playing && !frozen && clipRate > 0 && !isReverse(c) && !hasCurve(c) && mediaRate >= 0.0625 && mediaRate <= 16;
      el.muted =
        reverse ||
        ctx.muted ||
        inHandle ||
        !!c.disabled ||
        !!track?.muted ||
        clipRate === 0 ||
        (playing && !direct) ||
        (c.type === "video" && (!!c.audioDetached || !m.hasAudio));
      el.volume = Math.max(0, Math.min(1, gain));
      // what the element can't play itself is heard through a Web Audio voice that follows the clip's speed
      const audible =
        !ctx.muted && !inHandle && !c.disabled && !track?.muted && clipRate > 0 &&
        (c.type === "audio" || (!c.audioDetached && m.hasAudio));
      if (playing && !direct && audible && rate > 0) playStepAudio(c, m, u, gain, rate);
      el.preservesPitch = c.speed?.keepPitch ?? true;
      const speed = direct ? mediaRate : 1;
      if (el.playbackRate !== speed) el.playbackRate = speed;

      if (direct) {
        if (el.paused) {
          if (Math.abs(el.currentTime - local) > 0.05) el.currentTime = local;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - local) > 0.3 * mediaRate) {
          el.currentTime = local;
        }
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - local) > tolerance) el.currentTime = local;
      }
    }
  }

  private source(p: Project, c: Clip): CanvasImageSource | null {
    if (c.type === "video") {
      const v = this.videos.get(c.id);
      if (v && v.readyState >= 2 && !v.seeking) {
        this.rememberFrame(c.id, v);
        return v;
      }
      // mid-seek (fast scrubbing): show the last decoded frame instead of a black hole
      return this.lastFrames.get(c.id)?.canvas ?? null;
    }
    if (c.type === "image") {
      const m = getMedia(p, c.mediaId);
      if (!m) return null;
      let img = this.images.get(m.id);
      if (!img) {
        img = new Image();
        img.crossOrigin = "anonymous";
        img.src = fileUrl(m.path);
        this.images.set(m.id, img);
      }
      return img.complete && img.naturalWidth > 0 ? img : null;
    }
    return null;
  }
}
