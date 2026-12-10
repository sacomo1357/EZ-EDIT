import { useEffect, useMemo, useRef, useState } from "react";
import { Blend, Captions, Film, Folder, FolderPlus, Music, Plus, Search, SlidersHorizontal, Sparkles, TriangleAlert, Type, X } from "lucide-react";
import { useStore } from "../store";
import { fileUrl } from "../lib/backend";
import { ensureProxy, importSubtitle, pickAndImportMedia, relinkMedia, relinkMissingFromFolder, removeProxy } from "../lib/actions";
import { shortTime } from "../lib/time";
import type { Bin, MediaItem, TransitionType } from "../types";
import { TRANSITION_LABEL, TRANSITION_TYPES } from "../lib/transitions";
import { usedMediaIds } from "../lib/compound";
import { FILTERS, FILTER_GROUPS } from "../lib/filters";
import { filterThumb, loadPreviewSource } from "../lib/filterPreview";
import type { PreviewSource } from "../lib/filterPreview";
import { usePlugins } from "../lib/plugins/registry";
import { PluginIcon, PluginView } from "./PluginView";
import { _t } from "../lib/i18n";

/** "media" | "text" | "transition" | "filter" | "adjust", or "plugin:<pluginId>:<panelId>" for a plugin's tab */
type Tab = string;

export default function MediaPanel() {
  const [tab, setTab] = useState<Tab>("media");
  const pluginPanels = usePlugins((s) => s.panels);
  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "media", label: _t("미디어"), icon: <Film size={17} strokeWidth={1.7} /> },
    { id: "text", label: _t("텍스트"), icon: <Type size={17} strokeWidth={1.7} /> },
    { id: "transition", label: _t("전환"), icon: <Blend size={17} strokeWidth={1.7} /> },
    { id: "filter", label: _t("필터"), icon: <Sparkles size={17} strokeWidth={1.7} /> },
    { id: "adjust", label: _t("조정"), icon: <SlidersHorizontal size={17} strokeWidth={1.7} /> },
    ...pluginPanels.map((p) => ({
      id: `plugin:${p.pluginId}:${p.id}`,
      label: p.title,
      icon: <PluginIcon icon={p.icon} size={17} />,
    })),
  ];
  const plugin = tab.startsWith("plugin:") ? pluginPanels.find((p) => `plugin:${p.pluginId}:${p.id}` === tab) : undefined;
  // a plugin tab that was switched off or reloaded away falls back to the media tab
  const cur = tab.startsWith("plugin:") && !plugin ? "media" : tab;
  return (
    <div className="pane media-panel">
      <div className="icon-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={cur === t.id ? "active" : ""} onClick={() => setTab(t.id)} title={t.label}>
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>
      {plugin ? (
        <div className="pane-body plugin-panel">
          <PluginView pluginId={plugin.pluginId} spec={plugin} />
        </div>
      ) : cur === "media" ? (
        <MediaTab />
      ) : cur === "text" ? (
        <TextTab />
      ) : cur === "transition" ? (
        <TransitionTab />
      ) : cur === "filter" ? (
        <FilterTab />
      ) : (
        <AdjustTab />
      )}
    </div>
  );
}

type KindFilter = "all" | "video" | "image" | "audio";
const KIND_LABEL: Record<KindFilter, string> = { all: _t("전체"), video: _t("영상"), image: _t("이미지"), audio: _t("오디오") };

function MediaTab() {
  const media = useStore((s) => s.project.media);
  const clips = useStore((s) => s.project.clips);
  const bins = useStore((s) => s.project.bins) ?? [];
  const addBin = useStore((s) => s.addBin);
  const renameBin = useStore((s) => s.renameBin);
  const removeBin = useStore((s) => s.removeBin);
  const used = useMemo(() => usedMediaIds(clips), [clips]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [bin, setBin] = useState<string | null>(null);
  // inline folder name editing: id of the folder being renamed, or "new"
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; mediaId: string } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // a deleted folder can no longer be the active one
  const activeBin = bin && bins.some((b) => b.id === bin) ? bin : null;
  const q = query.trim().toLowerCase();
  const shown = media.filter(
    (m) => (activeBin ? m.bin === activeBin : true) && (kind === "all" || m.kind === kind) && (!q || m.name.toLowerCase().includes(q)),
  );
  const missing = media.filter((m) => m.offline).length;

  const commitEdit = () => {
    if (!editing) return;
    const name = editing.value.trim();
    if (name) {
      if (editing.id === "new") setBin(addBin(name));
      else renameBin(editing.id, name);
    }
    setEditing(null);
  };

  if (media.length === 0) {
    return (
      <div className="pane-body">
        <button className="dropzone" onClick={() => pickAndImportMedia()}>
          <span className="dz-icon">
            <Plus size={20} strokeWidth={2.2} />
          </span>
          <strong>{_t("가져오기")}</strong>
          <small>{_t("동영상 · 이미지 · 오디오 · 자막 파일을 여기로 끌어다 놓으세요")}</small>
        </button>
      </div>
    );
  }

  return (
    <div className="pane-body">
      <button className="import-row" onClick={() => pickAndImportMedia()}>
        <Plus size={15} strokeWidth={2.2} /> {_t("가져오기")}</button>

      {missing > 0 && (
        <div className="relink-banner">
          <TriangleAlert size={14} strokeWidth={2} />
          <span>{_t("원본을 찾을 수 없는 미디어 {0}개", missing)}</span>
          <button onClick={() => relinkMissingFromFolder()}>{_t("폴더에서 찾기")}</button>
        </div>
      )}

      <div className="media-tools">
        <div className="search-box">
          <Search size={13} strokeWidth={2} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={_t("파일 이름 검색")} spellCheck={false} />
          {query && (
            <button className="clear" onClick={() => setQuery("")} aria-label={_t("검색어 지우기")}>
              <X size={12} strokeWidth={2.2} />
            </button>
          )}
        </div>
        <div className="kind-chips">
          {(Object.keys(KIND_LABEL) as KindFilter[]).map((k) => (
            <button key={k} className={kind === k ? "active" : ""} onClick={() => setKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="bin-row">
          <button className={`bin-chip ${activeBin == null ? "active" : ""}`} onClick={() => setBin(null)}>
            {_t("전체")} <em>{media.length}</em>
          </button>
          {bins.map((b) =>
            editing?.id === b.id ? (
              <BinInput key={b.id} value={editing.value} onChange={(v) => setEditing({ id: b.id, value: v })} onDone={commitEdit} onCancel={() => setEditing(null)} />
            ) : (
              <button
                key={b.id}
                className={`bin-chip ${activeBin === b.id ? "active" : ""}`}
                onClick={() => setBin(b.id)}
                onDoubleClick={() => setEditing({ id: b.id, value: b.name })}
                title={_t("더블클릭: 이름 변경 · 우클릭: 폴더 삭제")}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (confirm(_t("폴더 “{0}”를 삭제할까요? 안의 미디어는 삭제되지 않고 최상위로 돌아갑니다.", b.name))) removeBin(b.id);
                }}
              >
                <Folder size={11} strokeWidth={2} /> {b.name} <em>{media.filter((m) => m.bin === b.id).length}</em>
              </button>
            ),
          )}
          {editing?.id === "new" ? (
            <BinInput value={editing.value} onChange={(v) => setEditing({ id: "new", value: v })} onDone={commitEdit} onCancel={() => setEditing(null)} />
          ) : (
            <button className="bin-chip add" onClick={() => setEditing({ id: "new", value: "" })} title={_t("새 폴더")}>
              <FolderPlus size={12} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="empty small">{_t("조건에 맞는 미디어가 없습니다.")}</p>
      ) : (
        <div className="media-grid">
          {shown.map((m) => (
            <MediaCard key={m.id} m={m} used={used.has(m.id)} onMenu={(x, y) => setMenu({ x, y, mediaId: m.id })} />
          ))}
        </div>
      )}
      {menu && <MediaMenu {...menu} bins={bins} onClose={() => setMenu(null)} />}
    </div>
  );
}

function BinInput({ value, onChange, onDone, onCancel }: { value: string; onChange: (v: string) => void; onDone: () => void; onCancel: () => void }) {
  return (
    <input
      className="bin-input"
      autoFocus
      value={value}
      placeholder={_t("폴더 이름")}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone();
        if (e.key === "Escape") onCancel();
        e.stopPropagation();
      }}
    />
  );
}

function MediaMenu({ x, y, mediaId, bins, onClose }: { x: number; y: number; mediaId: string; bins: Bin[]; onClose: () => void }) {
  const m = useStore((s) => s.project.media.find((i) => i.id === mediaId));
  const moveMedia = useStore((s) => s.moveMedia);
  const removeMedia = useStore((s) => s.removeMedia);
  const busy = useStore((s) => s.proxyBusy.includes(mediaId));
  if (!m) return null;
  const item = (label: string, fn: () => void, disabled = false) => (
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
  return (
    <div className="ctx-menu" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()}>
      {item(_t("원본 위치 지정…"), () => relinkMedia(m.id))}
      {m.kind === "video" &&
        (m.proxy
          ? item(_t("프록시 삭제 (원본으로 재생)"), () => removeProxy(m.id))
          : item(busy ? _t("프록시 생성 중…") : _t("프록시 만들기"), () => void ensureProxy(m, true), busy || m.offline))}
      {bins.length > 0 && <div className="ctx-sep">{_t("폴더로 이동")}</div>}
      {bins.map((b) => item(`${m.bin === b.id ? "✓ " : "　"}${b.name}`, () => moveMedia([m.id], b.id), m.bin === b.id))}
      {m.bin && item(_t("　폴더에서 꺼내기"), () => moveMedia([m.id], undefined))}
      <div className="ctx-sep" />
      {item(_t("프로젝트에서 제거"), () => removeMedia(m.id))}
    </div>
  );
}

function MediaCard({ m, used, onMenu }: { m: MediaItem; used: boolean; onMenu: (x: number, y: number) => void }) {
  const addMediaClip = useStore((s) => s.addMediaClip);
  const removeMedia = useStore((s) => s.removeMedia);
  const proxyBusy = useStore((s) => s.proxyBusy.includes(m.id));

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || m.offline) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
        useStore.setState({ mediaDrag: { mediaId: m.id, x: ev.clientX, y: ev.clientY } });
        cleanup();
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cleanup);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cleanup);
  };

  return (
    <div
      className={`media-card ${m.offline ? "offline" : ""}`}
      onPointerDown={onPointerDown}
      onDoubleClick={() => (m.offline ? relinkMedia(m.id) : addMediaClip(m.id))}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      title={`${m.name}\n${m.path}${m.width ? `\n${m.width}×${m.height}` : ""}${m.offline ? _t("\n(더블클릭: 원본 위치 지정)") : ""}`}
    >
      <div className="thumb">
        {m.thumbnail ? (
          <img src={fileUrl(m.thumbnail)} draggable={false} alt="" />
        ) : (
          <div className={`thumb-icon ${m.kind}`}>
            {m.kind === "audio" ? <Music size={22} strokeWidth={1.6} /> : <Film size={22} strokeWidth={1.6} />}
          </div>
        )}
        {m.kind !== "image" && <span className="dur">{shortTime(m.duration)}</span>}
        {used && <span className="used">{_t("사용 중")}</span>}
        {m.offline && <span className="used danger">{_t("오프라인")}</span>}
        {!m.offline && (proxyBusy || m.proxy) && <span className="proxy-badge">{proxyBusy ? _t("프록시 생성 중…") : "PROXY"}</span>}
        <button
          className="add"
          title={_t("재생 헤드 위치에 추가")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => addMediaClip(m.id)}
          disabled={m.offline}
        >
          <Plus size={14} strokeWidth={2.4} />
        </button>
        <button
          className="remove"
          title={_t("프로젝트에서 제거")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => removeMedia(m.id)}
        >
          <X size={13} strokeWidth={2.2} />
        </button>
      </div>
      <div className="name">{m.name}</div>
    </div>
  );
}

function TextTab() {
  const addText = useStore((s) => s.addText);
  return (
    <div className="pane-body">
      <button className="text-preset" onClick={addText}>
        <span className="sample">Aa</span>{_t("기본 텍스트 추가")}</button>
      <button className="text-preset" onClick={() => importSubtitle()}>
        <span className="sample sub">
          <Captions size={18} strokeWidth={1.7} />
        </span>{_t("자막 파일(.srt / .lrc / .ass) 불러오기")}</button>
      <p className="empty small">{_t("텍스트는 재생 헤드 위치의 오버레이 트랙에 추가됩니다.")}</p>
    </div>
  );
}

function AdjustTab() {
  const addAdjustment = useStore((s) => s.addAdjustment);
  return (
    <div className="pane-body">
      <button className="text-preset" onClick={addAdjustment}>
        <span className="sample sub">
          <SlidersHorizontal size={18} strokeWidth={1.7} />
        </span>{_t("조정 레이어 추가")}</button>
      <p className="empty small">
        {_t("재생 헤드 위치의 오버레이 트랙에 놓이며, 색보정(노출·대비·채도·LUT 등)이 그 아래의 모든 트랙에 한꺼번에 적용됩니다. 레이어의 길이를 줄이면 일부 구간에만 적용할 수 있습니다.")}</p>
    </div>
  );
}

function FilterTab() {
  // the filter shown as active: the one carried by the selected block / clip, when they all share it
  const activeId = useStore((s) => {
    const ids = new Set(s.project.clips.filter((c) => s.selectedIds.includes(c.id) && c.filter).map((c) => c.filter!.id));
    return ids.size === 1 ? [...ids][0] : null;
  });
  // the picture the thumbnails are made from: a frame of the selected clip, else the clip at the playhead, else the
  // first picture in the project; with none at all they are black
  const thumbPath = useStore((s) => {
    const p = s.project;
    const pic = (c: (typeof p.clips)[number] | undefined) =>
      c && (c.type === "video" || c.type === "image") ? p.media.find((m) => m.id === c.mediaId)?.thumbnail : undefined;
    const at = p.clips.find((c) => !c.disabled && s.playhead >= c.start && s.playhead < c.start + c.duration && pic(c));
    const sel = p.clips.find((c) => c.id === s.selectedClipId);
    return pic(sel) ?? pic(at) ?? pic(p.clips.find((c) => pic(c))) ?? "";
  });
  const [src, setSrc] = useState<{ key: string; data: PreviewSource }>({ key: "black", data: "black" });
  useEffect(() => {
    const url = thumbPath ? fileUrl(thumbPath) : "";
    if (!url) {
      setSrc({ key: "black", data: "black" });
      return;
    }
    let live = true;
    void loadPreviewSource(url).then((data) => live && setSrc(data ? { key: url, data } : { key: "scene", data: "scene" }));
    return () => {
      live = false;
    };
  }, [thumbPath]);
  return (
    <div className="pane-body">
      {FILTER_GROUPS.map((g) => (
        <div key={g.id}>
          <div className="filter-group">{g.label}</div>
          <div className="filter-grid">
            {FILTERS.filter((f) => f.group === g.id).map((f) => (
              <FilterCard key={f.id} id={f.id} name={f.name} active={activeId === f.id} src={src} />
            ))}
          </div>
        </div>
      ))}
      <p className="empty small">
        {_t("필터는 타임라인의 블록으로 들어가며, 그 아래 모든 트랙에 적용됩니다. 클릭하면 선택한 클립 구간(없으면 재생 헤드부터 5초)에 놓이고, 끌어다 놓으면 놓은 클립 구간이나 위치에 놓입니다. 블록의 길이를 줄이거나 늘려 적용 구간을 정하고, 강도와 필터 종류는 인스펙터에서 바꿉니다.")}</p>
    </div>
  );
}

function FilterCard({ id, name, active, src }: { id: string; name: string; active: boolean; src: { key: string; data: PreviewSource } }) {
  const addBlock = useStore((s) => s.addFilterBlock);
  const dragged = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    dragged.current = false;
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
        dragged.current = true;
        useStore.setState({ mediaDrag: { filter: id, x: ev.clientX, y: ev.clientY } });
        cleanup();
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cleanup);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cleanup);
  };
  return (
    <div
      className={`filter-card ${active ? "active" : ""}`}
      onPointerDown={onPointerDown}
      onClick={() => !dragged.current && addBlock(id)}
      title={name}
    >
      <div className="filter-thumb">
        <img src={filterThumb(id, src.data, src.key)} draggable={false} alt="" />
      </div>
      <div className="name">{name}</div>
    </div>
  );
}

function TransitionTab() {
  return (
    <div className="pane-body">
      <div className="trans-grid">
        {TRANSITION_TYPES.map((t) => (
          <TransitionCard key={t} type={t} />
        ))}
      </div>
      <p className="empty small">
        {_t("같은 트랙에서 맞붙은 두 클립 사이(컷)로 끌어다 놓으세요. 더블클릭하거나 +를 누르면 선택한 클립 또는 재생 헤드에 가장 가까운 컷에 적용됩니다.")}</p>
    </div>
  );
}

function TransitionCard({ type }: { type: TransitionType }) {
  const apply = useStore((s) => s.applyTransition);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
        useStore.setState({ mediaDrag: { transition: type, x: ev.clientX, y: ev.clientY } });
        cleanup();
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cleanup);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cleanup);
  };
  return (
    <div className="trans-card" onPointerDown={onPointerDown} onDoubleClick={() => apply(type)} title={TRANSITION_LABEL[type]}>
      <div className={`trans-thumb tt-${type}`}>
        <span className="ta" />
        <span className="tb" />
        <button
          className="add"
          title={_t("선택한 클립 / 재생 헤드 근처 컷에 적용")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => apply(type)}
        >
          <Plus size={14} strokeWidth={2.4} />
        </button>
      </div>
      <div className="name">{TRANSITION_LABEL[type]}</div>
    </div>
  );
}
