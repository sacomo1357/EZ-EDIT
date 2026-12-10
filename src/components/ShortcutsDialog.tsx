import { useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Download, Plus, RotateCcw, Upload, X } from "lucide-react";
import { backend } from "../lib/backend";
import { useStore } from "../store";
import {
  COMMANDS,
  COMMAND_GROUPS,
  PRESET_LABEL,
  applyPreset,
  comboOf,
  currentPreset,
  exportBindings,
  importBindings,
  isCustomized,
  keysOf,
  prettyCombo,
  resetBindings,
  setCapturing,
  setKeys,
  useBindingsVersion,
} from "../lib/shortcuts";
import type { PresetId } from "../lib/shortcuts";
import { _t } from "../lib/i18n";

const PRESET_NOTE: Record<PresetId, string> = {
  default: _t("기본 키 배치로 되돌렸습니다"),
  premiere: _t("Premiere Pro 방식 키 배치를 적용했습니다"),
  davinci: _t("DaVinci Resolve 방식 키 배치를 적용했습니다"),
};

/** Shortcut settings tab: pick a preset, search, rebind any command, back up / restore as a .json file. */
export default function ShortcutsPanel() {
  useBindingsVersion();
  const [query, setQuery] = useState("");
  // which chip is waiting for a key: a command id plus the slot index ("add" = a new combo)
  const [capture, setCapture] = useState<{ id: string; slot: number | "add" } | null>(null);
  const [note, setNote] = useState("");
  const notify = useStore((s) => s.notify);

  // while waiting for a key, swallow the next key press and store it
  useEffect(() => {
    if (!capture) return;
    setCapturing(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setCapture(null);
      const combo = comboOf(e);
      if (!combo) return; // a modifier on its own: keep waiting
      const cur = keysOf(capture.id);
      const next =
        capture.slot === "add"
          ? [...cur.filter((k) => k !== combo), combo]
          : cur.map((k, i) => (i === capture.slot ? combo : k)).filter((k, i, a) => a.indexOf(k) === i);
      const taken = setKeys(capture.id, next);
      setNote(taken.length ? _t("“{0}”에서 같은 단축키를 해제했습니다", taken.join("”, “")) : "");
      setCapture(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setCapturing(false);
    };
  }, [capture]);

  const exportFile = async () => {
    const path = await save({ defaultPath: "ezedit-shortcuts.json", filters: [{ name: _t("단축키 설정"), extensions: ["json"] }] });
    if (!path) return;
    try {
      await backend.exportTextFile(path, exportBindings());
      notify(_t("단축키 설정을 내보냈습니다"));
    } catch (e) {
      notify(_t("내보내기 실패: {0}", e), "error");
    }
  };

  const importFile = async () => {
    const picked = await open({ multiple: false, filters: [{ name: _t("단축키 설정"), extensions: ["json"] }] });
    if (!picked || Array.isArray(picked)) return;
    try {
      const n = importBindings(await backend.readText(picked));
      setNote(_t("단축키 설정을 가져왔습니다 (프리셋과 다른 {0}개 적용)", n));
    } catch (e) {
      notify(_t("가져오기 실패: {0}", e instanceof Error ? e.message : String(e)), "error");
    }
  };

  const q = query.trim().toLowerCase();
  const visible = COMMANDS.filter(
    (c) => !c.hidden && (!q || c.label.toLowerCase().includes(q) || keysOf(c.id).some((k) => prettyCombo(k).toLowerCase().includes(q))),
  );

  return (
    <div className="sc-panel">
      <div className="sc-bar">
        <select
          className="thin"
          value={currentPreset()}
          onChange={(e) => {
            applyPreset(e.target.value as PresetId);
            setNote(PRESET_NOTE[e.target.value as PresetId]);
          }}
          aria-label={_t("프리셋")}
        >
          {(Object.keys(PRESET_LABEL) as PresetId[]).map((p) => (
            <option key={p} value={p}>
              {PRESET_LABEL[p]}
            </option>
          ))}
        </select>
        <input className="sc-search" placeholder={_t("명령 또는 키 검색")} value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
      </div>
      <div className="sc-bar sc-tools">
        <button className="btn-ghost sc-reset" onClick={() => void importFile()} title={_t("단축키 설정 파일(.json) 불러오기")}>
          <Upload size={13} /> {_t("가져오기")}</button>
        <button className="btn-ghost sc-reset" onClick={() => void exportFile()} title={_t("현재 단축키를 파일(.json)로 저장")}>
          <Download size={13} /> {_t("내보내기")}</button>
        <button
          className="btn-ghost sc-reset"
          disabled={!isCustomized() && currentPreset() === "default"}
          onClick={() => {
            resetBindings();
            setNote(_t("모든 단축키를 기본값으로 되돌렸습니다"));
          }}
        >
          <RotateCcw size={13} /> {_t("기본값으로 초기화")}</button>
      </div>
      <div className="sc-list">
        {COMMAND_GROUPS.map((g) => {
          const rows = visible.filter((c) => c.group === g);
          if (!rows.length) return null;
          return (
            <section key={g}>
              <h4>{g}</h4>
              {rows.map((c) => (
                <div className="sc-row" key={c.id}>
                  <span className="sc-name">{c.label}</span>
                  <span className="sc-keys">
                    {keysOf(c.id).map((k, i) => (
                      <span key={k} className={`sc-chip ${capture?.id === c.id && capture.slot === i ? "waiting" : ""}`}>
                        <button onClick={() => setCapture({ id: c.id, slot: i })} title={_t("클릭한 뒤 새 키를 누르세요")}>
                          {capture?.id === c.id && capture.slot === i ? _t("키를 누르세요…") : prettyCombo(k)}
                        </button>
                        <button className="x" onClick={() => setKeys(c.id, keysOf(c.id).filter((_, j) => j !== i))} aria-label={_t("이 단축키 삭제")}>
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                    {capture?.id === c.id && capture.slot === "add" ? (
                      <span className="sc-chip waiting">
                        <button>{_t("키를 누르세요…")}</button>
                      </span>
                    ) : (
                      <button className="sc-add" onClick={() => setCapture({ id: c.id, slot: "add" })} title={_t("단축키 추가")}>
                        <Plus size={12} />
                        {keysOf(c.id).length === 0 && <span>{_t("지정 안 됨")}</span>}
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <footer className="sc-foot">
        {capture ? _t("원하는 키 조합을 누르세요 (Esc: 취소)") : note || _t("단축키를 클릭하면 바꿀 수 있고, 다른 명령과 겹치면 그쪽이 해제됩니다.")}
      </footer>
    </div>
  );
}
