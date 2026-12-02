import { useStore } from "../store";
import type { Clip, MediaItem, Project } from "../types";
import { fileUrl } from "./backend";
import { getMedia, projectDuration } from "./project";
import { drawFrame, visibleClipsAt } from "./render";
import { dbToGain, snapFrame } from "./time";
import { propAt } from "./keyframes";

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
    for (const el of [...this.videos.values(), ...this.audios.values()]) {
      el.pause();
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

  private element(c: Clip, m: MediaItem): HTMLMediaElement {
    if (c.type === "video") {
      let v = this.videos.get(c.id);
      if (!v || v.dataset.path !== m.path) {
        v?.pause();
        v = document.createElement("video");
        v.preload = "auto";
        v.playsInline = true;
        v.dataset.path = m.path;
        v.src = fileUrl(m.path);
        this.videos.set(c.id, v);
      }
      return v;
    }
    let a = this.audios.get(c.id);
    if (!a || a.dataset.path !== m.path) {
      a?.pause();
      a = new Audio();
      a.preload = "auto";
      a.dataset.path = m.path;
      a.src = fileUrl(m.path);
      this.audios.set(c.id, a);
    }
    return a;
  }

  private sync(p: Project, t: number, playingIn: boolean, rate: number) {
    // reverse shuttle (J) can't use media playback: elements are stepped by seeking, silently
    const reverse = playingIn && rate < 0;
    const playing = playingIn && !reverse;
    const live = new Set<string>();
    const tolerance = 0.5 / p.fps;
    for (const c of p.clips) {
      if (c.type !== "video" && c.type !== "audio") continue;
      const m = getMedia(p, c.mediaId);
      if (!m || m.offline) continue;
      const track = p.tracks.find((x) => x.id === c.trackId);
      live.add(c.id);
      const el = this.element(c, m);
      const local = c.in + (t - c.start);
      const active = t >= c.start && t < c.start + c.duration;

      if (!active) {
        if (!el.paused) el.pause();
        // pre-roll so the first frame is ready when the clip starts
        if (t < c.start && c.start - t < 1.5 && !el.seeking && Math.abs(el.currentTime - c.in) > 0.05) {
          el.currentTime = c.in;
        }
        continue;
      }

      const u = t - c.start;
      let gain = dbToGain(propAt(c, "volumeDb", t - c.start));
      if (c.audio.fadeIn > 0 && u < c.audio.fadeIn) gain *= u / c.audio.fadeIn;
      const rem = c.duration - u;
      if (c.audio.fadeOut > 0 && rem < c.audio.fadeOut) gain *= rem / c.audio.fadeOut;
      el.muted =
        reverse || !!c.disabled || !!track?.muted || (c.type === "video" && (!!c.audioDetached || !m.hasAudio));
      el.volume = Math.max(0, Math.min(1, gain));
      const speed = playing ? rate : 1;
      if (el.playbackRate !== speed) el.playbackRate = speed;

      if (playing) {
        if (el.paused) {
          if (Math.abs(el.currentTime - local) > 0.05) el.currentTime = local;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - local) > 0.3 * rate) {
          el.currentTime = local;
        }
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - local) > tolerance) el.currentTime = local;
      }
    }
    for (const [id, el] of [...this.videos, ...this.audios]) {
      if (!live.has(id)) {
        el.pause();
        el.removeAttribute("src");
        el.load();
        this.videos.delete(id);
        this.audios.delete(id);
        this.lastFrames.delete(id);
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
        img.src = fileUrl(m.path);
        this.images.set(m.id, img);
      }
      return img.complete && img.naturalWidth > 0 ? img : null;
    }
    return null;
  }
}
