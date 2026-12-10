import { useEffect } from "react";
import { useStore } from "../store";
import { trackCuts } from "../lib/transitions";
import { _t } from "../lib/i18n";

/** How far (px) from a cut a dropped transition still snaps to it. */
const CUT_PICK_PX = 40;

/**
 * Internal drag from the resource panel to the timeline. Implemented with pointer events
 * because Tauri's native file-drop handler disables HTML5 drag & drop inside the webview on Windows.
 */
export function useMediaDrag() {
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = useStore.getState().mediaDrag;
      if (d) useStore.setState({ mediaDrag: { ...d, x: e.clientX, y: e.clientY } });
    };
    const up = (e: PointerEvent) => {
      const s = useStore.getState();
      const d = s.mediaDrag;
      if (!d) return;
      useStore.setState({ mediaDrag: null });
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      // lanes sit underneath clips, so resolve the lane by coordinates rather than hit target
      const lane = [...document.querySelectorAll<HTMLElement>("[data-lane]")].find((l) => {
        const r = l.getBoundingClientRect();
        return e.clientY >= r.top && e.clientY < r.bottom && e.clientX >= r.left && e.clientX <= r.right;
      });
      if (d.filter) {
        // a filter block: over the clip it is dropped on, at the drop point of an overlay lane, or on the preview
        const clipId = el?.closest<HTMLElement>("[data-clip]")?.dataset.clip;
        const over = clipId ? s.project.clips.find((c) => c.id === clipId) : undefined;
        if (over && over.type !== "audio") {
          s.addFilterBlock(d.filter, { start: over.start, duration: over.duration });
        } else if (lane && el?.closest("[data-timeline]")) {
          const t = Math.max(0, (e.clientX - lane.getBoundingClientRect().left) / s.zoom);
          s.addFilterBlock(d.filter, { start: t, trackId: lane.dataset.lane });
        } else if (el?.closest("[data-player]")) {
          s.addFilterBlock(d.filter);
        }
        return;
      }
      if (d.transition) {
        if (!lane || !el?.closest("[data-timeline]")) return;
        const rect = lane.getBoundingClientRect();
        const t = (e.clientX - rect.left) / s.zoom;
        const cut = trackCuts(s.project, lane.dataset.lane!)
          .map((x) => ({ ...x, dist: Math.abs(x.t - t) * s.zoom }))
          .sort((a, b) => a.dist - b.dist)[0];
        if (!cut || cut.dist > CUT_PICK_PX) {
          s.notify(_t("전환은 같은 트랙에서 맞붙은 두 클립 사이(컷)에 놓아야 합니다"), "error");
          return;
        }
        s.applyTransition(d.transition, cut.b.id);
        return;
      }
      if (!d.mediaId) return;
      if (lane && el?.closest("[data-timeline]")) {
        const rect = lane.getBoundingClientRect();
        const t = Math.max(0, (e.clientX - rect.left) / s.zoom);
        s.addMediaClip(d.mediaId, lane.dataset.lane, t);
        return;
      }
      if (el?.closest("[data-drop-newtrack]") || el?.closest("[data-timeline]")) {
        const rect = document.querySelector<HTMLElement>("[data-lane]")?.getBoundingClientRect();
        const t = rect ? Math.max(0, (e.clientX - rect.left) / s.zoom) : s.playhead;
        s.addMediaClip(d.mediaId, undefined, t);
        return;
      }
      if (el?.closest("[data-player]")) s.addMediaClip(d.mediaId);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);
}
