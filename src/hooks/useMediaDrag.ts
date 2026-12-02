import { useEffect } from "react";
import { useStore } from "../store";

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
