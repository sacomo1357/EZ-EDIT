import { useEffect } from "react";
import { handleKey } from "../lib/shortcuts";
import { useStore } from "../store";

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

/**
 * Global keyboard handling. The key map lives in `lib/shortcuts.ts` (defaults, presets and the user's
 * own bindings, editable in the shortcut settings).
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // the start screen has no timeline to act on
      if (useStore.getState().view === "home") return;
      void handleKey(e, isTyping(e));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
