import { useMemo, useState } from "react";
import { Captions, Film, Music, Plus, Type, X } from "lucide-react";
import { useStore } from "../store";
import { fileUrl } from "../lib/backend";
import { importSubtitle, pickAndImportMedia } from "../lib/actions";
import { shortTime } from "../lib/time";
import type { MediaItem } from "../types";

type Tab = "media" | "text";

export default function MediaPanel() {
  const [tab, setTab] = useState<Tab>("media");
  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "media", label: "미디어", icon: <Film size={17} strokeWidth={1.7} /> },
    { id: "text", label: "텍스트", icon: <Type size={17} strokeWidth={1.7} /> },
  ];
  return (
    <div className="pane media-panel">
      <div className="icon-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>
      {tab === "media" ? <MediaTab /> : <TextTab />}
    </div>
  );
}

function MediaTab() {
  const media = useStore((s) => s.project.media);
  const clips = useStore((s) => s.project.clips);
  const used = useMemo(() => new Set(clips.map((c) => c.mediaId)), [clips]);

  if (media.length === 0) {
    return (
      <div className="pane-body">
        <button className="dropzone" onClick={() => pickAndImportMedia()}>
          <span className="dz-icon">
            <Plus size={20} strokeWidth={2.2} />
          </span>
          <strong>가져오기</strong>
          <small>동영상 · 이미지 · 오디오 · 자막 파일을 여기로 끌어다 놓으세요</small>
        </button>
      </div>
    );
  }

  return (
    <div className="pane-body">
      <button className="import-row" onClick={() => pickAndImportMedia()}>
        <Plus size={15} strokeWidth={2.2} /> 가져오기
      </button>
      {(
        <div className="media-grid">
          {media.map((m) => (
            <MediaCard key={m.id} m={m} used={used.has(m.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function MediaCard({ m, used }: { m: MediaItem; used: boolean }) {
  const addMediaClip = useStore((s) => s.addMediaClip);
  const removeMedia = useStore((s) => s.removeMedia);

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
      onDoubleClick={() => !m.offline && addMediaClip(m.id)}
      title={`${m.name}\n${m.path}${m.width ? `\n${m.width}×${m.height}` : ""}`}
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
        {used && <span className="used">사용 중</span>}
        {m.offline && <span className="used danger">오프라인</span>}
        <button
          className="add"
          title="재생 헤드 위치에 추가"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => addMediaClip(m.id)}
          disabled={m.offline}
        >
          <Plus size={14} strokeWidth={2.4} />
        </button>
        <button
          className="remove"
          title="프로젝트에서 제거"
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
        <span className="sample">Aa</span>
        기본 텍스트 추가
      </button>
      <button className="text-preset" onClick={() => importSubtitle()}>
        <span className="sample sub">
          <Captions size={18} strokeWidth={1.7} />
        </span>
        자막 파일(.srt) 불러오기
      </button>
      <p className="empty small">텍스트는 재생 헤드 위치의 오버레이 트랙에 추가됩니다.</p>
    </div>
  );
}
