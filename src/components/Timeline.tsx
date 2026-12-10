import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { settings } from "../lib/settings";
import { usePlugins } from "../lib/plugins/registry";
import { Blend, Eye, EyeOff, Film, ImagePlus, Layers, Lock, LockOpen, Music, Volume2, VolumeX, X } from "lucide-react";
import { useStore } from "../store";
import { propAt, shiftKeyframes, sortedKeys, visualKeyTimes } from "../lib/keyframes";
import { edgeSpans } from "../lib/animation";
import { TRANSITION_LABEL, trackCuts, transitionMap } from "../lib/transitions";
import { fileUrl } from "../lib/backend";
import { drawWaveform, usePeaks } from "../lib/peaks";
import { shortcutLabel, useBindingsVersion } from "../lib/shortcuts";
import {
  clipEnd,
  getMedia,
  hasSourceRange,
  inAfterLeftTrim,
  inAfterRightTrim,
  hasCurve,
  isReverse,
  maxClipDuration,
  maxLeftExtend,
  overlaps,
  projectDuration,
  speedOf,
  addTrack,
  createTrack,
  trackAccepts,
} from "../lib/project";
import { shortTime, snapFrame } from "../lib/time";
import type { Clip, MediaItem, Track } from "../types";
import { _t } from "../lib/i18n";

export const HEADER_W = 168;
const RULER_H = 28;
const SNAP_PX = 8;
const EDGE_PX = 7;

export function rowHeight(t: Track) {
  return t.kind === "main" ? 64 : 46;
}

interface Preview {
  clipId: string;
  trackId: string;
  start: number;
  in: number;
  duration: number;
  valid: boolean;
  /** dragged below the last track: dropping creates a new track of this kind */
  newKind?: "overlay" | "audio";
}

interface DragInfo {
  mode: "move" | "trim-l" | "trim-r";
  clip: Clip;
  sx: number;
  /** scrollLeft when the drag started; auto-scroll adds to the pointer delta */
  scroll0: number;
  lastX: number;
  lastY: number;
  alt: boolean;
  targets: number[];
  moved: boolean;
}

/** Distance from the viewport edge (px) where auto-scroll kicks in. */
const EDGE_ZONE = 56;

/** px per frame: gentle near the zone border, faster the closer (or further past) the edge. */
function edgeSpeed(depth: number) {
  const r = Math.min(1.6, Math.max(0, depth / EDGE_ZONE));
  return 2 + 18 * r * r;
}

/**
 * Scrolls the timeline horizontally while a drag holds the pointer near its left/right edge,
 * calling `onScroll` after each step so the drag can recompute against the new scroll position.
 */
function useEdgeScroll(scrollRef: React.RefObject<HTMLDivElement>) {
  const st = useRef<{ x: number; onScroll: () => void; raf: number } | null>(null);
  const loop = () => {
    const s = st.current;
    const el = scrollRef.current;
    if (!s || !el) return;
    const r = el.getBoundingClientRect();
    const left = r.left + HEADER_W;
    let v = 0;
    if (s.x < left + EDGE_ZONE) v = -edgeSpeed(left + EDGE_ZONE - s.x);
    else if (s.x > r.right - EDGE_ZONE) v = edgeSpeed(s.x - (r.right - EDGE_ZONE));
    if (v) {
      const before = el.scrollLeft;
      el.scrollLeft = before + v;
      if (el.scrollLeft !== before) s.onScroll();
    }
    s.raf = requestAnimationFrame(loop);
  };
  return useMemo(
    () => ({
      track(x: number, onScroll: () => void) {
        if (st.current) {
          st.current.x = x;
          st.current.onScroll = onScroll;
        } else {
          st.current = { x, onScroll, raf: requestAnimationFrame(loop) };
        }
      },
      stop() {
        if (st.current) cancelAnimationFrame(st.current.raf);
        st.current = null;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
}

export default function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const playing = useStore((s) => s.playing);
  const selectedIds = useStore((s) => s.selectedIds);
  const hoverScrub = useStore((s) => s.hoverScrub);
  const selectedTransId = useStore((s) => s.selectedTransId);
  const transDragging = useStore((s) => !!s.mediaDrag?.transition);

  const scrollRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const drag = useRef<DragInfo | null>(null);
  const edge = useEdgeScroll(scrollRef);
  const mediaEdge = useEdgeScroll(scrollRef);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);
  const [viewW, setViewW] = useState(1000);
  // horizontal scroll, quantised so clips only re-render (their visible filmstrip tiles) every 256 px
  const [scrollX, setScrollX] = useState(0);

  const total = projectDuration(project);
  const contentW = Math.max((total + 30) * zoom, viewW - HEADER_W);

  const trackTops = useMemo(() => {
    const m = new Map<string, number>();
    let y = 0;
    for (const t of project.tracks) {
      m.set(t.id, y);
      y += rowHeight(t);
    }
    return { map: m, height: y };
  }, [project.tracks]);

  // view width + ctrl/wheel zoom around the cursor
  useEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => {
      setViewW(el.clientWidth);
      useStore.setState({ timelineViewW: el.clientWidth });
    });
    ro.observe(el);
    const onWheel = (e: WheelEvent) => {
      // Alt/Shift + wheel: horizontal scroll
      if (e.altKey || e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaY || e.deltaX;
        return;
      }
      // Preferences: "scroll" = Ctrl+wheel zooms; "zoom" = the plain wheel zooms and Ctrl+wheel scrolls sideways
      const zoomMode = settings().wheel === "zoom";
      if (zoomMode && e.ctrlKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaY || e.deltaX;
        return;
      }
      if (zoomMode ? e.ctrlKey : !e.ctrlKey) return;
      e.preventDefault();
      const s = useStore.getState();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left - HEADER_W + el.scrollLeft;
      const tAt = x / s.zoom;
      const nz = Math.min(600, Math.max(4, s.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      s.setZoom(nz);
      requestAnimationFrame(() => {
        el.scrollLeft = tAt * nz - (e.clientX - rect.left - HEADER_W);
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    const onScroll = () => setScrollX(Math.floor(el.scrollLeft / 256) * 256);
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  // dragging media in from the resource panel also scrolls at the edges
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.mediaDrag === prev.mediaDrag) return;
        const d = s.mediaDrag;
        const el = scrollRef.current;
        if (!d || !el) return mediaEdge.stop();
        const r = el.getBoundingClientRect();
        if (d.y >= r.top && d.y <= r.bottom) mediaEdge.track(d.x, () => {});
        else mediaEdge.stop();
      }),
    [mediaEdge],
  );

  // Follow the playhead while playing (Preferences: page by page, smoothly, or not at all): only when it was
  // on screen and runs off the right edge. If the user scrolls it out of view, leave their scroll alone until it comes back.
  useEffect(() => {
    if (!playing) return;
    let wasVisible = true;
    return useStore.subscribe((s, prev) => {
      if (s.playhead === prev.playhead) return;
      const mode = settings().follow;
      if (mode === "off") return;
      const el = scrollRef.current;
      if (!el) return;
      const x = s.playhead * s.zoom;
      const left = el.scrollLeft;
      const view = el.clientWidth - HEADER_W;
      const right = left + view;
      if (mode === "smooth") {
        // once the playhead passes 60 % of the view it stays there while the timeline glides underneath
        const edge60 = left + view * 0.6;
        if (wasVisible && x > edge60 && x <= right + s.zoom) {
          el.scrollLeft = Math.max(0, x - view * 0.6);
          return;
        }
      } else if (wasVisible && x > right - 40 && x <= right + s.zoom) {
        el.scrollLeft = Math.max(0, x - 80);
        wasVisible = true;
        return;
      }
      wasVisible = x >= left && x <= right - 40;
    });
  }, [playing]);

  const ghostKind = preview?.newKind;
  const lanesHeight = trackTops.height + (ghostKind ? rowHeight(createTrack(ghostKind, "")) : 0);

  const trackAtY = (clientY: number): Track | undefined => {
    const rect = lanesRef.current!.getBoundingClientRect();
    const y = clientY - rect.top;
    return project.tracks.find((t) => {
      const top = trackTops.map.get(t.id)!;
      return y >= top && y < top + rowHeight(t);
    });
  };

  const timeAtX = (clientX: number) => {
    const rect = lanesRef.current!.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left) / zoom);
  };

  /* ---------------- clip interactions ---------------- */

  const onClipPointerDown = (e: React.PointerEvent, c: Clip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setMenu(null);
    const s = useStore.getState();
    const track = s.project.tracks.find((t) => t.id === c.trackId);
    if (s.tool === "razor") {
      if (!track?.locked) s.splitAt(c.id, timeAtX(e.clientX));
      return;
    }
    // Ctrl/Shift-click adds to / removes from the selection
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      s.toggleSelect(c.id);
      return;
    }
    if (s.selectedIds.includes(c.id)) useStore.setState({ selectedClipId: c.id });
    else s.select(c.id);
    if (track?.locked) return;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const mode: DragInfo["mode"] = ox < EDGE_PX ? "trim-l" : ox > r.width - EDGE_PX ? "trim-r" : "move";
    const targets = [0, s.playhead];
    for (const o of s.project.clips) if (o.id !== c.id) targets.push(o.start, clipEnd(o));
    drag.current = {
      mode,
      clip: c,
      sx: e.clientX,
      scroll0: scrollRef.current!.scrollLeft,
      lastX: e.clientX,
      lastY: e.clientY,
      alt: e.altKey || e.ctrlKey,
      targets,
      moved: false,
    };
    el.setPointerCapture(e.pointerId);
  };

  const snapTo = (t: number, targets: number[], enabled: boolean) => {
    if (!enabled) return { t, d: Infinity };
    let best = { t, d: SNAP_PX / zoom };
    for (const x of targets) {
      const d = Math.abs(x - t);
      if (d < best.d) best = { t: x, d };
    }
    return best;
  };

  const onClipPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    // holding Ctrl (or Alt) while dragging ignores snapping
    d.alt = e.altKey || e.ctrlKey;
    updateClipDrag();
    if (d.moved) edge.track(e.clientX, updateClipDrag);
  };

  /** Recomputes the drag preview from the last pointer position (also called after auto-scroll). */
  const updateClipDrag = () => {
    const d = drag.current;
    if (!d) return;
    const s = useStore.getState();
    const p = s.project;
    const c = d.clip;
    const dx = d.lastX - d.sx + (scrollRef.current!.scrollLeft - d.scroll0);
    if (!d.moved && Math.abs(dx) < 3 && d.mode === "move" && trackAtY(d.lastY)?.id === c.trackId) return;
    d.moved = true;
    const dt = dx / zoom;
    const minDur = 1 / p.fps;
    const snapOn = s.snap && !d.alt;

    let next: Preview = { clipId: c.id, trackId: c.trackId, start: c.start, in: c.in, duration: c.duration, valid: true };

    if (d.mode === "move") {
      let ns = Math.max(0, c.start + dt);
      const a = snapTo(ns, d.targets, snapOn);
      const b = snapTo(ns + c.duration, d.targets, snapOn);
      if (a.d <= b.d && a.d !== Infinity) ns = a.t;
      else if (b.d !== Infinity) ns = b.t - c.duration;
      ns = Math.max(0, snapFrame(ns, p.fps));
      const over = trackAtY(d.lastY);
      const target = over && trackAccepts(over.kind, c.type) && !over.locked ? over : p.tracks.find((t) => t.id === c.trackId)!;
      next = { ...next, start: ns, trackId: target.id };
      // pointer below the last track: a new track is created on drop (audio clip -> audio track, anything else -> overlay)
      const laneY = d.lastY - lanesRef.current!.getBoundingClientRect().top;
      if (laneY >= trackTops.height) next.newKind = c.type === "audio" ? "audio" : "overlay";
    } else if (d.mode === "trim-l") {
      const hasSource = hasSourceRange(c);
      // how far the left edge may still move earlier (source runs out); speed changes this
      const room = hasSource ? maxLeftExtend(p, c) : Infinity;
      let ns = c.start + dt;
      ns = Math.max(ns, 0, c.start - room);
      ns = Math.min(ns, clipEnd(c) - minDur);
      const sn = snapTo(ns, d.targets, snapOn);
      if (sn.d !== Infinity && sn.t < clipEnd(c) - minDur && sn.t >= c.start - room) ns = sn.t;
      ns = snapFrame(ns, p.fps);
      const delta = ns - c.start;
      next = { ...next, start: ns, in: hasSource ? inAfterLeftTrim(c, delta) : c.in, duration: c.duration - delta };
    } else {
      const max = maxClipDuration(p, c);
      let ne = clipEnd(c) + dt;
      const sn = snapTo(ne, d.targets, snapOn);
      if (sn.d !== Infinity) ne = sn.t;
      let nd = Math.min(max, Math.max(minDur, ne - c.start));
      nd = Math.min(max, snapFrame(nd, p.fps));
      next = { ...next, duration: nd, in: hasSourceRange(c) ? inAfterRightTrim(c, nd) : c.in };
    }

    const track = p.tracks.find((t) => t.id === next.trackId)!;
    next.valid = next.newKind != null || (track.kind === "main" && s.magnet) || !overlaps(p, next.trackId, next.start, next.duration, [c.id]);
    setPreview(next);
  };

  const onClipPointerUp = () => {
    edge.stop();
    const d = drag.current;
    drag.current = null;
    const pv = preview;
    setPreview(null);
    if (!d || !d.moved || !pv || !pv.valid) return;
    useStore.getState().edit((p) => {
      const c = p.clips.find((x) => x.id === pv.clipId);
      if (!c) return;
      // left trim moves the clip's local time origin; keep keyframes where they were on screen
      if (d.mode === "trim-l") shiftKeyframes(c, pv.start - c.start);
      c.trackId = pv.newKind ? addTrack(p, pv.newKind).id : pv.trackId;
      c.start = pv.start;
      c.in = pv.in;
      c.duration = pv.duration;
      c.audio.fadeIn = Math.min(c.audio.fadeIn, c.duration);
      c.audio.fadeOut = Math.min(c.audio.fadeOut, c.duration);
    });
  };

  /* ---------------- ruler / empty lane scrubbing ---------------- */

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    // scrubbing while playing: hold playback during the drag, then carry on from the new spot
    const resume = s.playing;
    s.setPlaying(false);
    let lastX = e.clientX;
    const apply = () => s.setPlayhead(snapFrame(timeAtX(lastX), s.project.fps));
    apply();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      apply();
      edge.track(lastX, apply);
    };
    const up = () => {
      edge.stop();
      if (resume) useStore.getState().setPlaying(true);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const onLanePointerDown = (e: React.PointerEvent) => {
    setMenu(null);
    if (!e.ctrlKey && !e.shiftKey) useStore.getState().select(null);
    scrub(e);
  };

  return (
    <div className="timeline" data-timeline onClick={() => menu && setMenu(null)}>
      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-inner" style={{ width: HEADER_W + contentW }}>
          <div className="tl-ruler-row" style={{ height: RULER_H }}>
            <div className="tl-corner" style={{ width: HEADER_W }}>
              <span className="muted small">{_t("{0}개 트랙", project.tracks.length)}</span>
            </div>
            <Ruler width={contentW} zoom={zoom} fps={project.fps} onPointerDown={scrub} />
          </div>

          <div className="tl-body">
            <div className="tl-headers" style={{ width: HEADER_W }}>
              {project.tracks.map((t) => (
                <TrackHeader key={t.id} track={t} />
              ))}
            </div>
            <div
              className="tl-lanes"
              ref={lanesRef}
              style={{ width: contentW, height: lanesHeight }}
              onPointerMove={(e) => {
                if (hoverScrub && e.buttons === 0 && !drag.current) useStore.getState().setHoverTime(timeAtX(e.clientX));
              }}
              onPointerLeave={() => hoverScrub && useStore.getState().setHoverTime(null)}
            >
              <RangeBand height={trackTops.height} />
              {project.tracks.map((t) => (
                <div
                  key={t.id}
                  className={`lane ${t.kind} ${t.locked ? "locked" : ""} ${t.hidden ? "hidden" : ""}`}
                  data-lane={t.id}
                  style={{ top: trackTops.map.get(t.id), height: rowHeight(t) }}
                  onPointerDown={onLanePointerDown}
                />
              ))}
              {ghostKind && (
                <div
                  className={`lane ${ghostKind} new-ghost`}
                  style={{ top: trackTops.height, height: rowHeight(createTrack(ghostKind, "")) }}
                />
              )}
              {project.clips.map((c) => {
                const pv = preview?.clipId === c.id ? preview : null;
                const track = pv?.newKind
                  ? createTrack(pv.newKind, "")
                  : project.tracks.find((t) => t.id === (pv?.trackId ?? c.trackId));
                if (!track) return null;
                return (
                  <ClipView
                    key={c.id}
                    clip={c}
                    media={getMedia(project, c.mediaId)}
                    track={track}
                    top={pv?.newKind ? trackTops.height : trackTops.map.get(track.id)!}
                    zoom={zoom}
                    selected={selectedIds.includes(c.id)}
                    left={(pv?.start ?? c.start) * zoom}
                    width={(pv?.duration ?? c.duration) * zoom}
                    sourceIn={pv?.in ?? c.in}
                    viewFrom={scrollX - HEADER_W - 256}
                    viewTo={scrollX + viewW + 256}
                    invalid={pv ? !pv.valid : false}
                    onPointerDown={onClipPointerDown}
                    onPointerMove={onClipPointerMove}
                    onPointerUp={onClipPointerUp}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      useStore.getState().select(c.id);
                      setMenu({ x: e.clientX, y: e.clientY, clipId: c.id });
                    }}
                  />
                );
              })}
              {/* transitions: a badge centred on each cut that has one */}
              {!preview &&
                project.clips.map((b) => {
                  const side = b.transIn && transitionMap(project).get(b.id)?.in;
                  const track = side && project.tracks.find((t) => t.id === b.trackId);
                  if (!side || !track) return null;
                  const w = Math.max(16, side.d * zoom);
                  return (
                    <div
                      key={`tr-${b.id}`}
                      className={`tl-trans ${selectedTransId === b.id ? "selected" : ""}`}
                      style={{
                        left: side.cut * zoom - w / 2,
                        width: w,
                        top: trackTops.map.get(track.id)! + rowHeight(track) / 2 - 9,
                      }}
                      title={_t("{0} · {1}초", TRANSITION_LABEL[side.type], side.d.toFixed(2))}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        setMenu(null);
                        useStore.getState().selectTransition(b.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        useStore.getState().removeTransition(b.id);
                      }}
                    >
                      <Blend size={11} strokeWidth={2} />
                    </div>
                  );
                })}
              {/* while a transition is dragged in, show where it can land */}
              {transDragging &&
                project.tracks
                  .filter((t) => t.kind !== "audio" && !t.locked)
                  .flatMap((t) =>
                    trackCuts(project, t.id).map((x) => (
                      <div
                        key={`cut-${x.b.id}`}
                        className="tl-cut-target"
                        style={{ left: x.t * zoom - 2, top: trackTops.map.get(t.id)! + 2, height: rowHeight(t) - 4 }}
                      />
                    )),
                  )}
              <HoverLine height={trackTops.height} />
              <PlayheadLine height={trackTops.height} />
            </div>
          </div>
          {project.clips.length > 0 && (
            <div className="tl-newtrack" data-drop-newtrack style={{ marginLeft: HEADER_W }}>
              {_t("여기에 놓으면 새 트랙에 배치됩니다")}</div>
          )}
        </div>
      </div>
      {project.clips.length === 0 && (
        <div className="tl-empty" style={{ left: HEADER_W + 16, top: RULER_H + 16 }}>
          <ImagePlus size={22} strokeWidth={1.6} />
          <div>
            <strong>{_t("미디어를 이곳으로 끌어와 편집을 시작하세요")}</strong>
            <span>{_t("리소스 패널의 파일을 끌어오거나, 파일을 더블클릭하면 메인 트랙에 추가됩니다")}</span>
          </div>
        </div>
      )}
      {menu && <ClipMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/* ---------------- sub components ---------------- */

function PlayheadLine({ height }: { height: number }) {
  const playhead = useStore((s) => s.playhead);
  const zoom = useStore((s) => s.zoom);
  // exactly the lane height: anything longer pokes out below the sticky track headers when scrolled
  return <div className="tl-playhead" style={{ left: playhead * zoom, height }} />;
}

/** Thin line under the pointer while hover scrubbing (S). */
function HoverLine({ height }: { height: number }) {
  const t = useStore((s) => (s.hoverScrub && !s.playing ? s.hoverTime : null));
  const zoom = useStore((s) => s.zoom);
  if (t == null) return null;
  return <div className="tl-hover" style={{ left: t * zoom, height }} />;
}

/** Shaded In/Out range across the lanes (I / O). */
function RangeBand({ height }: { height: number }) {
  const inP = useStore((s) => s.inPoint);
  const outP = useStore((s) => s.outPoint);
  const zoom = useStore((s) => s.zoom);
  const total = useStore((s) => projectDuration(s.project));
  if (inP == null && outP == null) return null;
  const a = inP ?? 0;
  const b = outP ?? total;
  return <div className="tl-range" style={{ left: a * zoom, width: Math.max(0, b - a) * zoom, height }} />;
}

/** In/Out brackets and markers on the ruler. */
function RulerMarks() {
  const inP = useStore((s) => s.inPoint);
  const outP = useStore((s) => s.outPoint);
  const markers = useStore((s) => s.project.markers);
  const zoom = useStore((s) => s.zoom);
  const total = useStore((s) => projectDuration(s.project));
  return (
    <>
      {(inP != null || outP != null) && (
        <div className="ruler-range" style={{ left: (inP ?? 0) * zoom, width: Math.max(0, (outP ?? total) - (inP ?? 0)) * zoom }}>
          {inP != null && <span className="in">I</span>}
          {outP != null && <span className="out">O</span>}
        </div>
      )}
      {markers?.map((m) => <div key={m.id} className="marker" style={{ left: m.time * zoom }} title={_t("마커 (M: 추가/삭제)")} />)}
    </>
  );
}

const STEPS = [1 / 30, 1 / 10, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

const Ruler = memo(function Ruler({
  width,
  zoom,
  fps,
  onPointerDown,
}: {
  width: number;
  zoom: number;
  fps: number;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  const step = STEPS.find((s) => s * zoom >= 90) ?? 600;
  const minor = step / 5;
  const ticks: React.ReactNode[] = [];
  const count = Math.ceil(width / zoom / minor);
  for (let i = 0; i <= count && i < 6000; i++) {
    const t = i * minor;
    const major = i % 5 === 0;
    ticks.push(
      <div key={i} className={`tick ${major ? "major" : ""}`} style={{ left: t * zoom }}>
        {major && <span>{step < 1 ? `${shortTime(t)}.${String(Math.round((t % 1) * fps)).padStart(2, "0")}f` : shortTime(t)}</span>}
      </div>,
    );
  }
  return (
    <div className="ruler" style={{ width }} onPointerDown={onPointerDown}>
      {ticks}
      <RulerMarks />
      <RulerHead />
    </div>
  );
});

function RulerHead() {
  const playhead = useStore((s) => s.playhead);
  const zoom = useStore((s) => s.zoom);
  return <div className="ruler-head" style={{ left: playhead * zoom }} />;
}

const TI = { size: 14, strokeWidth: 1.8 };
const KIND_ICON: Record<Track["kind"], React.ReactNode> = {
  main: <Film size={13} strokeWidth={1.8} />,
  overlay: <Layers size={13} strokeWidth={1.8} />,
  audio: <Music size={13} strokeWidth={1.8} />,
};

function TrackHeader({ track }: { track: Track }) {
  const updateTrack = useStore((s) => s.updateTrack);
  const removeTrack = useStore((s) => s.removeTrack);
  return (
    <div className={`track-header ${track.kind}`} style={{ height: rowHeight(track) }}>
      <span className="tname" title={track.name}>
        <span className="tkind">{KIND_ICON[track.kind]}</span>
        {track.name}
      </span>
      <div className="tbtns">
        {track.kind !== "audio" && (
          <button
            className={track.hidden ? "off" : ""}
            onClick={() => updateTrack(track.id, { hidden: !track.hidden })}
            title={track.hidden ? _t("트랙 보이기") : _t("트랙 숨기기")}
          >
            {track.hidden ? <EyeOff {...TI} /> : <Eye {...TI} />}
          </button>
        )}
        <button
          className={track.muted ? "off" : ""}
          onClick={() => updateTrack(track.id, { muted: !track.muted })}
          title={track.muted ? _t("음소거 해제") : _t("음소거")}
        >
          {track.muted ? <VolumeX {...TI} /> : <Volume2 {...TI} />}
        </button>
        <button
          className={track.locked ? "on" : ""}
          onClick={() => updateTrack(track.id, { locked: !track.locked })}
          title={track.locked ? _t("잠금 해제") : _t("트랙 잠금")}
        >
          {track.locked ? <Lock {...TI} /> : <LockOpen {...TI} />}
        </button>
        {track.kind !== "main" && (
          <button className="del" onClick={() => removeTrack(track.id)} title={_t("트랙 삭제 (포함된 클립도 삭제)")}>
            <X {...TI} />
          </button>
        )}
      </div>
    </div>
  );
}

interface ClipViewProps {
  clip: Clip;
  media?: MediaItem;
  track: Track;
  top: number;
  zoom: number;
  left: number;
  width: number;
  sourceIn: number;
  /** visible range in lane pixels (filmstrip tiles outside it are not drawn) */
  viewFrom: number;
  viewTo: number;
  selected: boolean;
  invalid: boolean;
  onPointerDown: (e: React.PointerEvent, c: Clip) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

const VOL_MIN = -60;
const VOL_MAX = 20;
const VOL_PAD = 8;

/**
 * Volume line over a selected clip: drag it up/down to change the volume (a dB label follows), drag it on a
 * clip with keyframes to add one, drag the dots to move them (time and value), double-click the line to add a
 * keyframe and a dot (or right-click it) to remove it.
 */
function VolumeLine({ clip, height, strip }: { clip: Clip; height: number; strip?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; db: number } | null>(null);
  const keys = sortedKeys(clip, "volumeDb");
  const pad = strip ? 3 : VOL_PAD;
  const span = height - 2 * pad;
  const dbToY = (db: number) => pad + (1 - (Math.min(VOL_MAX, Math.max(VOL_MIN, db)) - VOL_MIN) / (VOL_MAX - VOL_MIN)) * span;
  const snapDb = (db: number) => {
    const r = Math.round(Math.min(VOL_MAX, Math.max(VOL_MIN, db)) * 10) / 10;
    return Math.abs(r) < 0.6 ? 0 : r; // sticks to 0 dB
  };
  const yToDb = (y: number) => snapDb(VOL_MIN + (1 - (y - pad) / span) * (VOL_MAX - VOL_MIN));
  // the thin strip under a video clip is too short for an absolute mapping: dragging is relative there
  const STRIP_DB_PER_PX = 0.5;

  // the curve, sampled so eased segments look right
  const dur = Math.max(1e-6, clip.duration);
  const times = new Set<number>([0, dur, ...keys.map((k) => k.t)]);
  if (keys.length > 1) for (let i = 1; i < 80; i++) times.add((dur * i) / 80);
  const pts = [...times]
    .filter((t) => t >= 0 && t <= dur)
    .sort((a, b) => a - b)
    .map((t) => `${((t / dur) * 1000).toFixed(1)},${dbToY(propAt(clip, "volumeDb", t)).toFixed(1)}`)
    .join(" ");

  const pointer = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { u: ((e.clientX - r.left) / Math.max(1, r.width)) * dur, x: e.clientX - r.left, y: e.clientY - r.top };
  };

  type Mode = "line" | { keyId: string };
  const startDrag = (e: React.PointerEvent, mode: Mode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const el = e.currentTarget as HTMLElement | SVGElement;
    el.setPointerCapture(e.pointerId);
    const s = useStore.getState();
    const drag = `${clip.id}-volline-${performance.now()}`;
    const down = pointer(e);
    const keyed = keys.length > 0;
    const startDb = typeof mode === "object" ? (keys.find((k) => k.id === mode.keyId)?.v ?? 0) : propAt(clip, "volumeDb", down.u);
    let keyId = typeof mode === "object" ? mode.keyId : null;
    let started = typeof mode === "object";
    const move = (ev: PointerEvent) => {
      const p = pointer(ev);
      if (!started) {
        if (Math.abs(ev.clientY - e.clientY) < 2) return;
        started = true;
        // a clip with keyframes grows a new one where the line was grabbed
        if (keyed) keyId = s.addVolumeKey(clip.id, down.u);
      }
      const db = strip ? snapDb(startDb + (e.clientY - ev.clientY) * STRIP_DB_PER_PX) : yToDb(p.y);
      if (keyId) s.moveVolumeKey(clip.id, keyId, typeof mode === "object" ? p.u : undefined, db, drag);
      else s.setVolume(clip.id, db, drag);
      setTip({ x: p.x, y: dbToY(db), db });
    };
    const up = () => {
      setTip(null);
      el.removeEventListener("pointermove", move as EventListener);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move as EventListener);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div className={`vol-layer ${strip ? "strip" : ""}`} ref={ref} style={strip ? { height } : undefined}>
      <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none">
        <polyline className="vol-line" points={pts} />
        <polyline
          className="vol-hit"
          points={pts}
          onPointerDown={(e) => startDrag(e, "line")}
          onDoubleClick={(e) => {
            e.stopPropagation();
            useStore.getState().addVolumeKey(clip.id, pointer(e).u);
          }}
          onContextMenu={(e) => e.stopPropagation()}
        />
      </svg>
      {keys.map((k) => (
        <div
          key={k.id}
          className="vol-key"
          style={{ left: `${(k.t / dur) * 100}%`, top: dbToY(k.v) }}
          title={_t("{0} dB — 더블클릭 또는 우클릭: 키프레임 삭제", k.v.toFixed(1))}
          onPointerDown={(e) => startDrag(e, { keyId: k.id })}
          onDoubleClick={(e) => {
            e.stopPropagation();
            useStore.getState().removeVolumeKey(clip.id, k.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            useStore.getState().removeVolumeKey(clip.id, k.id);
          }}
        />
      ))}
      {tip && (
        <div
          className="vol-tip"
          style={{ left: Math.max(24, tip.x), top: strip ? -28 : Math.min(height - 24, Math.max(2, tip.y - 28)) }}
        >
          {tip.db.toFixed(1)}dB
        </div>
      )}
    </div>
  );
}

function ClipView(props: ClipViewProps) {
  const { clip: c, media, track, top, zoom, left, width, selected, invalid } = props;
  const h = rowHeight(track);
  const hasSound = c.type === "audio" || (c.type === "video" && !!media?.hasAudio && !c.audioDetached);
  const label = c.type === "text" ? c.text?.text.split("\n")[0] : c.name ?? media?.name;
  const strip = c.type === "video" && media?.filmstrip && media.filmstripCount ? media : null;
  const thumb = !strip && (c.type === "video" || c.type === "image") && media?.thumbnail ? fileUrl(media.thumbnail) : null;
  // video clips that carry sound get a thin audio strip along the bottom (picture above, volume below)
  const AS = c.type === "video" && hasSound ? (h >= 60 ? 22 : 16) : 0;
  return (
    <div
      data-clip={c.id}
      className={`clip ${c.type} ${c.type === "adjustment" && c.filter ? "filter-block" : ""} ${selected ? "selected" : ""} ${c.disabled ? "disabled" : ""} ${invalid ? "invalid" : ""} ${media?.offline ? "offline" : ""} ${
        c.audioDetached ? "detached" : ""
      }`}
      style={{
        left,
        width: Math.max(2, width),
        top: top + 3,
        height: h - 6,
        backgroundImage: thumb ? `url("${thumb}")` : undefined,
      }}
      onPointerDown={(e) => props.onPointerDown(e, c)}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onContextMenu={props.onContextMenu}
      title={`${label ?? ""}\n${c.duration.toFixed(2)}s`}
    >
      {strip && (
        <Filmstrip
          media={strip}
          sourceIn={props.sourceIn}
          width={Math.max(2, width)}
          height={h - 6 - AS}
          bottom={AS}
          zoom={zoom}
          visFrom={props.viewFrom - left}
          visTo={props.viewTo - left}
        />
      )}
      {AS > 0 && <div className="audio-strip" style={{ height: AS }} />}
      {hasSound && media && !media.offline && !c.disabled && speedOf(c) > 0 && (
        <Waveform
          path={media.path}
          clip={c}
          sourceIn={props.sourceIn}
          width={Math.max(2, width)}
          height={AS > 0 ? AS - 2 : h - 6}
          strip={AS > 0}
          zoom={zoom}
        />
      )}
      {c.audio.fadeIn > 0 && c.type !== "image" && c.type !== "text" && (
        <div className="fade in" style={{ width: c.audio.fadeIn * zoom }} />
      )}
      {c.audio.fadeOut > 0 && c.type !== "image" && c.type !== "text" && (
        <div className="fade out" style={{ width: c.audio.fadeOut * zoom }} />
      )}
      {/* animation presets: entrance / exit spans along the top edge, combo as a full-width line */}
      {c.anim && c.type !== "audio" && (
        <>
          {c.anim.combo && <div className="anim-band combo" />}
          {c.anim.in && <div className="anim-band in" style={{ width: edgeSpans(c).inD * zoom }} />}
          {c.anim.out && <div className="anim-band out" style={{ width: edgeSpans(c).outD * zoom }} />}
        </>
      )}
      <span className="clabel">
        {c.type === "text" ? "T " : c.type === "audio" ? "♪ " : c.type === "adjustment" ? (c.filter ? "✦ " : "◐ ") : c.type === "compound" ? "▣ " : ""}
        {label}
      </span>
      {c.speed && (c.speed.rate !== 1 || c.speed.reverse || hasCurve(c)) && (
        <span className="spd-badge">
          {isReverse(c) ? "◀ " : ""}
          {speedOf(c) === 0 ? _t("정지") : hasCurve(c) ? _t("곡선 ") : ""}
          {speedOf(c) === 0 ? "" : `${Number(speedOf(c).toFixed(2))}×`}
        </span>
      )}
      {/* keyframes of the selected clip, as small diamonds along its bottom edge */}
      {selected && c.keyframes && c.type !== "audio" && (
        <div className="kf-marks" style={{ bottom: AS + 1 }}>
          {visualKeyTimes(c)
            .filter((t) => t >= 0 && t <= c.duration + 1e-6)
            .map((t) => (
              <span key={t} className="kf-mark" style={{ left: (t - (props.sourceIn - c.in)) * zoom }} />
            ))}
        </div>
      )}
      {selected && hasSound && !c.disabled && !track.locked && !invalid &&
        (AS > 0 ? <VolumeLine clip={c} height={AS} strip /> : <VolumeLine clip={c} height={h - 10} />)}
      <div className="edge l" />
      <div className="edge r" />
    </div>
  );
}

/** Waveform of the clip's source window, drawn on a canvas that fills the audio strip (or the whole audio clip). */
const Waveform = memo(function Waveform({
  path,
  clip: c,
  sourceIn,
  width,
  height,
  strip,
  zoom,
}: {
  path: string;
  clip: Clip;
  sourceIn: number;
  width: number;
  height: number;
  strip: boolean;
  zoom: number;
}) {
  const peaks = usePeaks(path);
  const ref = useRef<HTMLCanvasElement>(null);
  const rate = speedOf(c);
  const reverse = isReverse(c);
  const gain = Math.min(4, 10 ** (c.audio.volumeDb / 20));
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !peaks) return;
    cv.width = Math.min(4096, Math.max(2, Math.round(width)));
    cv.height = Math.max(2, Math.round(height));
    drawWaveform(cv, peaks, sourceIn, (width / zoom) * rate, {
      color: strip ? "rgba(140, 190, 255, 0.9)" : "rgba(220, 255, 240, 0.6)",
      gain,
      reverse,
    });
  }, [peaks, sourceIn, width, height, zoom, rate, reverse, gain, strip]);
  if (!peaks) return null;
  return <canvas ref={ref} className={`waveform ${strip ? "strip" : ""}`} style={{ height }} />;
});

/** Safety cap on tiles drawn for one clip (the visible window is normally far fewer). */
const MAX_TILES = 400;

/**
 * Frame tiles along a video clip: each tile keeps the video's aspect ratio and shows the frame from the source
 * time at its position, picked out of the media's filmstrip sprite (N frames spread evenly over the file).
 * Zooming in adds more tiles instead of stretching them; only tiles inside the visible window are drawn.
 */
const Filmstrip = memo(function Filmstrip({
  media,
  sourceIn,
  width,
  height,
  bottom = 0,
  zoom,
  visFrom,
  visTo,
}: {
  media: MediaItem;
  sourceIn: number;
  width: number;
  height: number;
  /** space left free under the tiles (the audio strip) */
  bottom?: number;
  zoom: number;
  /** visible range in clip-local pixels */
  visFrom: number;
  visTo: number;
}) {
  const n = media.filmstripCount!;
  const aspect = media.width && media.height ? media.width / media.height : 16 / 9;
  const tileW = Math.max(16, Math.round(height * aspect));
  const count = Math.ceil(width / tileW);
  const i0 = Math.max(0, Math.floor(visFrom / tileW));
  const i1 = Math.min(count, Math.max(i0, Math.ceil(visTo / tileW)), i0 + MAX_TILES);
  const url = `url("${fileUrl(media.filmstrip!)}")`;
  const tiles: React.ReactNode[] = [];
  for (let i = i0; i < i1; i++) {
    // source time at the middle of this tile → nearest sprite frame
    const t = sourceIn + ((i + 0.5) * tileW) / zoom;
    const idx = Math.min(n - 1, Math.max(0, Math.floor((t / media.duration) * n)));
    tiles.push(
      <div
        key={i}
        className="strip-tile"
        style={{
          left: i * tileW,
          width: tileW,
          backgroundImage: url,
          backgroundSize: `${n * 100}% 100%`,
          backgroundPosition: `${n > 1 ? (idx / (n - 1)) * 100 : 0}% 0`,
        }}
      />,
    );
  }
  return (
    <div className="filmstrip" style={{ bottom }}>
      {tiles}
    </div>
  );
});

function ClipMenu({ x, y, clipId, onClose }: { x: number; y: number; clipId: string; onClose: () => void }) {
  useBindingsVersion();
  const project = useStore((s) => s.project);
  const pluginItems = usePlugins((st) => st.clipMenu);
  const c = project.clips.find((cl) => cl.id === clipId);
  if (!c) return null;
  const m = getMedia(project, c.mediaId);
  const s = useStore.getState();
  const item =(label: string, fn: () => void, disabled = false) => (
    <button
      disabled={disabled}
      onClick={() => {
        fn();
        onClose();
      }}
    >
      {label}
    </button>
  );
  const ph = s.playhead;
  return (
    <div className="ctx-menu" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()}>
      {item(_t("재생 헤드에서 분할  {0}", shortcutLabel("clip.split")), () => s.splitAt(c.id, ph), !(ph > c.start && ph < clipEnd(c)))}
      {c.type === "video" && c.audioDetached
        ? item(_t("오디오 복원  {0}", shortcutLabel("audio.detach")), () => s.toggleDetachAudio())
        : item(_t("오디오 분리  {0}", shortcutLabel("audio.detach")), () => s.detachAudio(c.id), !(c.type === "video" && m?.hasAudio))}
      {item(`${c.disabled ? _t("클립 활성화") : _t("클립 비활성화")}  ${shortcutLabel("clip.toggleEnabled")}`, () => s.toggleClipsEnabled())}
      {c.type === "compound"
        ? item(_t("컴파운드 클립 해제  {0}", shortcutLabel("clip.uncompound")), () => s.breakCompound())
        : item(_t("컴파운드 클립 만들기  {0}", shortcutLabel("clip.compound")), () => s.makeCompound())}
      {item(_t("복사  {0}", shortcutLabel("edit.copy")), () => s.copySelection())}
      {item(_t("속성 복사  {0}", shortcutLabel("edit.copyAttrs")), () => s.copyAttrs())}
      {item(_t("속성 붙여넣기…  {0}", shortcutLabel("edit.pasteAttrs")), () => s.openPasteAttrs(), !s.attrClip)}
      {item(_t("잘라내기  {0}", shortcutLabel("edit.cut")), () => s.cutSelection())}
      {item(_t("삭제  {0}", shortcutLabel("edit.delete")), () => s.deleteSelected())}
      {pluginItems
        .filter((p) => !p.when || p.when(c))
        .map((p, i) => (
          <Fragment key={`${p.pluginId}:${p.id}`}>
            {i === 0 && <div className="ctx-sep" />}
            {item(p.label, () => p.onClick(c))}
          </Fragment>
        ))}
    </div>
  );
}
