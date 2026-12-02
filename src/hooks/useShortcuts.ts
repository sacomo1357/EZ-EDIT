import { useEffect } from "react";
import { useStore } from "../store";
import { openProject, pickAndImportMedia, saveProject } from "../lib/actions";
import { projectDuration } from "../lib/project";
import { toggleFullscreen } from "../components/Player";
import type { PreviewZoom } from "../types";

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return type !== "range" && type !== "checkbox" && type !== "button";
  }
  return false;
}

const PREVIEW_STEPS: PreviewZoom[] = [0.5, "fit", 1];

/** Not built yet (speed, keyframes, groups, compound clips, link) — say so instead of doing nothing. */
const LATER: Record<string, string> = {
  group: "클립 그룹",
  compound: "컴파운드 클립",
  speed: "속도 패널",
  curve: "곡선 속도",
  keyframe: "키프레임 그래프",
  link: "링크(연동)",
};

/**
 * Keyboard map (fixed for now; customisation comes in Phase 2).
 * `e.code` is used for punctuation so the keys work on any layout / IME state.
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const { shiftKey: shift, altKey: alt, code } = e;
      const later = (what: keyof typeof LATER) => s.notify(`${LATER[what]}은(는) 다음 단계(Phase 2)에서 지원됩니다`);
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };

      // ---- project shortcuts: work even while typing ----
      if (ctrl && !shift && code === "KeyS") return run(() => saveProject(alt));
      if (ctrl && !shift && !alt && code === "KeyO") return run(() => openProject());
      if (ctrl && !shift && !alt && code === "KeyE") return run(() => useStore.setState({ exportOpen: true }));
      if (ctrl && !shift && !alt && code === "KeyI") return run(() => pickAndImportMedia());
      if (ctrl && shift && code === "KeyF") return run(() => toggleFullscreen());

      if (isTyping(e) || s.exportOpen) return;

      // ---- Ctrl combinations ----
      if (ctrl) {
        if (code === "KeyZ" && !shift) return run(s.undo);
        if ((code === "KeyZ" && shift) || code === "KeyY") return run(s.redo);
        if (code === "KeyC") return run(s.copySelection);
        if (code === "KeyX") return run(s.cutSelection);
        if (code === "KeyV") return run(s.paste);
        if (code === "KeyA") return run(s.selectAll);
        if (code === "KeyB") return run(shift ? s.splitAllAtPlayhead : s.splitAtPlayhead);
        if (code === "KeyG") return run(() => later("group"));
        if (code === "KeyS" && shift) return run(s.toggleDetachAudio);
        if (code === "Period") return run(() => s.nudgeVolume(0.1));
        if (code === "Comma") return run(() => s.nudgeVolume(-0.1));
        if (code === "Equal" || code === "NumpadAdd") return run(() => s.setZoom(s.zoom * 1.25));
        if (code === "Minus" || code === "NumpadSubtract") return run(() => s.setZoom(s.zoom / 1.25));
        if (code === "KeyR") return run(() => later("speed"));
        return;
      }

      // ---- Alt combinations ----
      if (alt) {
        if (shift && (code === "Equal" || code === "NumpadAdd" || code === "Minus" || code === "NumpadSubtract")) {
          return run(() => {
            const i = PREVIEW_STEPS.indexOf(s.previewZoom);
            const dir = code === "Equal" || code === "NumpadAdd" ? 1 : -1;
            s.setPreviewZoom(PREVIEW_STEPS[Math.max(0, Math.min(PREVIEW_STEPS.length - 1, i + dir))]);
          });
        }
        if (shift && code === "KeyZ") return run(() => s.setPreviewZoom("fit"));
        if (shift && code === "KeyM") return run(() => s.gotoMarker(-1));
        if (code === "KeyX") return run(s.clearRange);
        if (code === "KeyG") return run(() => later("compound"));
        if (code === "KeyK") return run(() => later("keyframe"));
        return;
      }

      // ---- Shift combinations ----
      if (shift) {
        if (code === "ArrowLeft") return run(() => s.stepFrames(-10));
        if (code === "ArrowRight") return run(() => s.stepFrames(10));
        if (code === "KeyZ") return run(s.fitTimeline);
        if (code === "KeyX") return run(s.rangeFromSelection);
        if (code === "KeyM") return run(() => s.gotoMarker(1));
        if (code === "KeyB") return run(() => later("curve"));
        return;
      }

      // ---- single keys ----
      switch (code) {
        case "Space":
          return run(s.togglePlay);
        case "KeyJ":
          return run(() => s.shuttle(-1));
        case "KeyK":
          return run(() => s.shuttle(0));
        case "KeyL":
          return run(() => s.shuttle(1));
        case "ArrowLeft":
          return run(() => s.stepFrames(-1));
        case "ArrowRight":
          return run(() => s.stepFrames(1));
        case "ArrowUp":
          return run(() => s.gotoCut(-1));
        case "ArrowDown":
          return run(() => s.gotoCut(1));
        case "Home":
          return run(() => s.setPlayhead(0));
        case "End":
          return run(() => s.setPlayhead(projectDuration(s.project)));
        case "KeyI":
          return run(s.setInPoint);
        case "KeyO":
          return run(s.setOutPoint);
        case "KeyA":
          return run(() => s.setTool("select"));
        case "KeyB":
          return run(() => s.setTool("razor"));
        case "KeyQ":
          return run(() => s.rippleDelete("left"));
        case "KeyW":
          return run(() => s.rippleDelete("right"));
        case "BracketLeft":
          return run(() => s.selectSide("left"));
        case "BracketRight":
          return run(() => s.selectSide("right"));
        case "KeyV":
          return run(s.toggleClipsEnabled);
        case "KeyM":
          return run(s.addMarker);
        case "KeyP":
          return run(s.toggleMagnet);
        case "KeyN":
          return run(s.toggleSnap);
        case "KeyS":
          return run(s.toggleHoverScrub);
        case "Backquote":
          return run(() => later("link"));
        case "Delete":
        case "Backspace":
          return run(s.deleteSelected);
        case "Escape":
          if (!document.fullscreenElement) s.select(null);
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
