export function frameDur(fps: number) {
  return 1 / fps;
}

/** Rounds a time to the nearest frame boundary. */
export function snapFrame(t: number, fps: number) {
  return Math.round(t * fps) / fps;
}

export function timecode(t: number, fps: number) {
  const total = Math.max(0, Math.round(t * fps));
  const f = total % Math.round(fps);
  const s = Math.floor(total / Math.round(fps));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(f)}`;
}

export function shortTime(t: number) {
  const s = Math.max(0, t);
  const mm = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function dbToGain(db: number) {
  return db <= -60 ? 0 : Math.pow(10, db / 20);
}

export function uid(prefix = "") {
  return prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}
