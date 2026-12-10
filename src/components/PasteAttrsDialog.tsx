import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useStore } from "../store";
import { ATTR_LABEL, pasteableGroups } from "../lib/attrs";
import type { AttrGroup } from "../lib/attrs";
import { _t } from "../lib/i18n";

/** "속성 붙여넣기": pick which groups of the copied clip's settings go onto the selected clips. */
export default function PasteAttrsDialog() {
  const open = useStore((s) => s.pasteAttrsOpen);
  const snap = useStore((s) => s.attrClip);
  const selectedIds = useStore((s) => s.selectedIds);
  const clips = useStore((s) => s.project.clips);
  const [picked, setPicked] = useState<Set<AttrGroup>>(new Set());

  const targets = clips.filter((c) => selectedIds.includes(c.id));
  const groups = snap ? pasteableGroups(snap, targets) : [];

  // every available group starts ticked each time the dialog opens
  useEffect(() => {
    if (open) setPicked(new Set(groups));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => useStore.setState({ pasteAttrsOpen: false });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "Enter") useStore.getState().pasteAttrs([...picked]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, picked]);

  if (!open || !snap) return null;
  const toggle = (g: AttrGroup) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      return n;
    });

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal paste-attrs" onPointerDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>{_t("속성 붙여넣기")}</h3>
          <button className="ibtn" onClick={close} aria-label={_t("닫기")}>
            <X size={16} />
          </button>
        </header>
        <div className="attr-list">
          <p className="muted attr-note">
            {snap.sourceName ? _t("“{0}”의 속성을 선택한 클립 {1}개에 붙여넣습니다.", snap.sourceName, targets.length) : _t("복사한 클립의 속성을 선택한 클립 {0}개에 붙여넣습니다.", targets.length)}</p>
          {groups.map((g) => (
            <label key={g} className="attr-row">
              <input type="checkbox" checked={picked.has(g)} onChange={() => toggle(g)} />
              <span>{ATTR_LABEL[g]}</span>
            </label>
          ))}
        </div>
        <div className="actions attr-actions">
          <button className="btn-ghost" onClick={() => setPicked(new Set(picked.size === groups.length ? [] : groups))}>
            {picked.size === groups.length ? _t("모두 해제") : _t("모두 선택")}
          </button>
          <button className="btn-ghost" onClick={close}>
            {_t("취소")}</button>
          <button className="primary btn-wide" disabled={!picked.size} onClick={() => useStore.getState().pasteAttrs([...picked])}>
            {_t("붙여넣기")}</button>
        </div>
      </div>
    </div>
  );
}
