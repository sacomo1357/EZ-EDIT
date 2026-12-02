import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { AudioLines, Captions, ChevronDown, CircleCheck, Clapperboard, Cpu, X, Zap } from "lucide-react";
import { useStore } from "../store";
import { backend, inTauri } from "../lib/backend";
import { LOSSLESS, buildExportArgs, encoderLabel, estimateSizeMB, exportSize, pickHwEncoder } from "../lib/export";
import type { AudioFormat, ExportSettings, Fps, Quality, Resolution, VideoCodec, VideoContainer } from "../lib/export";
import { projectDuration } from "../lib/project";
import { buildSubtitles, subtitleClips } from "../lib/subtitles";
import { timecode } from "../lib/time";

interface ProgressEvent {
  progress: number;
  done: boolean;
  error: string | null;
  cancelled: boolean;
}

type Phase = "settings" | "running" | "done" | "error";
type Kind = "video" | "audio" | "subtitle";

const AUDIO_FORMATS: { id: AudioFormat; label: string; name: string }[] = [
  { id: "mp3", label: ".MP3", name: "MP3 오디오" },
  { id: "m4a", label: ".M4A (AAC)", name: "AAC 오디오" },
  { id: "wav", label: ".WAV", name: "WAV 오디오" },
  { id: "flac", label: ".FLAC", name: "FLAC 오디오" },
];

const RESOLUTIONS: { v: Resolution; label: string }[] = [
  { v: 480, label: "480p" },
  { v: 720, label: "720p" },
  { v: 1080, label: "1080p" },
  { v: 1440, label: "1440p (2K)" },
  { v: 2160, label: "2160p (4K)" },
];

const QUALITIES: { v: Quality; label: string }[] = [
  { v: "low", label: "낮음 (작은 파일)" },
  { v: "medium", label: "권장" },
  { v: "high", label: "높음" },
  { v: "custom", label: "사용자 지정 비트레이트" },
];

function fmtSize(mb: number) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export default function ExportDialog() {
  const open = useStore((s) => s.exportOpen);
  const project = useStore((s) => s.project);
  const ffmpeg = useStore((s) => s.ffmpegVersion);
  const hwEncoders = useStore((s) => s.hwEncoders);

  const [kind, setKind] = useState<Kind>("video");
  // video
  const [container, setContainer] = useState<VideoContainer>("mp4");
  const [resolution, setResolution] = useState<Resolution>(1080);
  const [fps, setFps] = useState<Fps>(30);
  const [codec, setCodec] = useState<VideoCodec>("h264");
  const [quality, setQuality] = useState<Quality>("medium");
  const [bitrateMbps, setBitrateMbps] = useState(10);
  const [rateControl, setRateControl] = useState<"vbr" | "cbr">("vbr");
  const [hwAccel, setHwAccel] = useState(true);
  // audio
  const [audioFormat, setAudioFormat] = useState<AudioFormat>("mp3");
  const [bitrate, setBitrate] = useState(192);
  // subtitles
  const [subFormat, setSubFormat] = useState<"srt" | "txt">("srt");
  const [subTrack, setSubTrack] = useState<string>("all");

  const inPoint = useStore((s) => s.inPoint);
  const outPoint = useStore((s) => s.outPoint);
  const hasRange = inPoint != null || outPoint != null;
  const [useRange, setUseRange] = useState(true);

  const [phase, setPhase] = useState<Phase>("settings");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [outPath, setOutPath] = useState("");
  const [startedAt, setStartedAt] = useState(0);
  const [usedEncoder, setUsedEncoder] = useState("");

  useEffect(() => {
    if (!inTauri) return;
    const un = listen<ProgressEvent>("export-progress", (e) => {
      const p = e.payload;
      if (!p.done) return setProgress(p.progress);
      if (p.cancelled) {
        setPhase("settings");
        setProgress(0);
      } else if (p.error) {
        setError(p.error);
        setPhase("error");
      } else {
        setProgress(1);
        setPhase("done");
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  if (!open) return null;

  const total = projectDuration(project);
  const range = hasRange && useRange ? { start: inPoint ?? 0, end: outPoint ?? total } : undefined;
  const length = range ? Math.max(0, range.end - range.start) : total;
  const size = exportSize(project, resolution);
  const lossless = LOSSLESS.includes(audioFormat);
  const hwList = hwEncoders ?? [];
  const encoder = pickHwEncoder(codec, hwAccel, hwList);
  const hwAvailable = pickHwEncoder(codec, true, hwList) != null;
  const subClips = subtitleClips(project, subTrack);
  const textTracks = project.tracks.filter((t) => project.clips.some((c) => c.trackId === t.id && c.type === "text"));
  const ext = kind === "video" ? container : kind === "audio" ? audioFormat : subFormat;

  const blockReason =
    kind !== "subtitle" && ffmpeg === false
      ? "FFmpeg를 찾을 수 없어 내보낼 수 없습니다"
      : total <= 0
        ? "타임라인이 비어 있습니다. 클립을 추가한 뒤 내보내세요"
        : kind === "subtitle" && subClips.length === 0
          ? "내보낼 텍스트/자막 클립이 없습니다"
          : null;

  const close = () => {
    if (phase === "running") return;
    setPhase("settings");
    setProgress(0);
    setError("");
    useStore.setState({ exportOpen: false });
  };

  const confirm = async () => {
    const filterName =
      kind === "video"
        ? `${container.toUpperCase()} 동영상`
        : kind === "audio"
          ? AUDIO_FORMATS.find((f) => f.id === audioFormat)!.name
          : subFormat === "srt"
            ? "SubRip 자막"
            : "텍스트";
    const picked = await save({ defaultPath: `${project.name}.${ext}`, filters: [{ name: filterName, extensions: [ext] }] });
    if (!picked) return;
    const path = picked.toLowerCase().endsWith(`.${ext}`) ? picked : `${picked}.${ext}`;
    setOutPath(path);
    setError("");

    if (kind === "subtitle") {
      try {
        await backend.exportTextFile(path, buildSubtitles(subClips, subFormat, range));
        setPhase("done");
      } catch (e) {
        setError(String(e));
        setPhase("error");
      }
      return;
    }

    const settings: ExportSettings =
      kind === "video"
        ? { kind, container, resolution, fps, codec, quality, bitrateMbps, rateControl, hwAccel, hwEncoders: hwList, outPath: path }
        : { kind, format: audioFormat, bitrate, outPath: path };
    try {
      useStore.getState().setPlaying(false);
      setUsedEncoder(kind === "video" ? encoderLabel(encoder, codec) : "");
      setProgress(0);
      setPhase("running");
      setStartedAt(Date.now());
      const job = await buildExportArgs(project, settings, range);
      await backend.startExport(job.args, job.total);
    } catch (e) {
      setError(String(e));
      setPhase("error");
    }
  };

  const elapsed = (Date.now() - startedAt) / 1000;
  const eta = progress > 0.02 ? (elapsed / progress) * (1 - progress) : null;

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal export-modal" onPointerDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>내보내기</h3>
          {phase !== "running" && (
            <button className="ibtn" onClick={close} aria-label="닫기">
              <X size={16} />
            </button>
          )}
        </header>

        {phase === "settings" && (
          <>
            <div className="ex-rows">
              <Row label="형식">
                <div className="kind-toggle three">
                  <button className={kind === "video" ? "active" : ""} onClick={() => setKind("video")}>
                    <Clapperboard size={15} strokeWidth={1.8} /> 동영상
                  </button>
                  <button className={kind === "audio" ? "active" : ""} onClick={() => setKind("audio")}>
                    <AudioLines size={15} strokeWidth={1.8} /> 오디오
                  </button>
                  <button className={kind === "subtitle" ? "active" : ""} onClick={() => setKind("subtitle")}>
                    <Captions size={15} strokeWidth={1.8} /> 자막
                  </button>
                </div>
              </Row>

              {kind === "video" && (
                <>
                  <Row label="확장자">
                    <Select value={container} onChange={(v) => setContainer(v as VideoContainer)}>
                      <option value="mp4">.MP4</option>
                      <option value="mov">.MOV</option>
                    </Select>
                  </Row>
                  <Row label="해상도">
                    <Select value={String(resolution)} onChange={(v) => setResolution(Number(v) as Resolution)}>
                      {RESOLUTIONS.map((r) => (
                        <option key={r.v} value={r.v}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                  </Row>
                  <Row label="프레임">
                    <Select value={String(fps)} onChange={(v) => setFps(Number(v) as Fps)}>
                      {[24, 25, 30, 50, 60].map((f) => (
                        <option key={f} value={f}>
                          {f}fps
                        </option>
                      ))}
                    </Select>
                  </Row>
                  <Row label="코덱">
                    <Select value={codec} onChange={(v) => setCodec(v as VideoCodec)}>
                      <option value="h264">H.264 (호환성 높음)</option>
                      <option value="hevc">HEVC / H.265 (파일 작음)</option>
                    </Select>
                  </Row>
                  <Row label="화질">
                    <Select value={quality} onChange={(v) => setQuality(v as Quality)}>
                      {QUALITIES.map((q) => (
                        <option key={q.v} value={q.v}>
                          {q.label}
                        </option>
                      ))}
                    </Select>
                  </Row>
                  {quality === "custom" && (
                    <Row label="비트레이트">
                      <div className="bitrate-row">
                        <input
                          type="number"
                          min={0.5}
                          max={200}
                          step={0.5}
                          value={bitrateMbps}
                          onChange={(e) => setBitrateMbps(Math.max(0.5, Number(e.target.value) || 0.5))}
                        />
                        <span className="muted small">Mbps</span>
                        <div className="kind-toggle mini">
                          {(["vbr", "cbr"] as const).map((r) => (
                            <button key={r} className={rateControl === r ? "active" : ""} onClick={() => setRateControl(r)}>
                              {r.toUpperCase()}
                            </button>
                          ))}
                        </div>
                      </div>
                    </Row>
                  )}
                  <Row label="가속">
                    <button
                      className={`hw-toggle ${encoder ? "on" : ""}`}
                      onClick={() => setHwAccel(!hwAccel)}
                      disabled={!hwAvailable}
                      title={
                        hwEncoders == null
                          ? "그래픽카드 인코더를 확인하는 중입니다"
                          : hwAvailable
                            ? "GPU로 디코딩·인코딩해 내보내기를 빠르게 합니다"
                            : "이 PC에서 사용할 수 있는 GPU 인코더가 없습니다"
                      }
                    >
                      {encoder ? <Zap size={14} /> : <Cpu size={14} />}
                      <span>{encoder ? `GPU 가속 · ${encoderLabel(encoder, codec)}` : `CPU · ${encoderLabel(null, codec)}`}</span>
                      <span className="switch" aria-hidden>
                        <span />
                      </span>
                    </button>
                  </Row>
                </>
              )}

              {kind === "audio" && (
                <>
                  <Row label="확장자">
                    <Select value={audioFormat} onChange={(v) => setAudioFormat(v as AudioFormat)}>
                      {AUDIO_FORMATS.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </Select>
                  </Row>
                  <Row label="음질">
                    {lossless ? (
                      <Select value="lossless" onChange={() => {}} disabled>
                        <option value="lossless">무손실</option>
                      </Select>
                    ) : (
                      <Select value={String(bitrate)} onChange={(v) => setBitrate(Number(v))}>
                        {[128, 192, 256, 320].map((b) => (
                          <option key={b} value={b}>
                            {b} kbps
                          </option>
                        ))}
                      </Select>
                    )}
                  </Row>
                </>
              )}

              {kind === "subtitle" && (
                <>
                  <Row label="확장자">
                    <Select value={subFormat} onChange={(v) => setSubFormat(v as "srt" | "txt")}>
                      <option value="srt">.SRT (시간 포함)</option>
                      <option value="txt">.TXT (텍스트만)</option>
                    </Select>
                  </Row>
                  <Row label="대상">
                    <Select value={subTrack} onChange={setSubTrack}>
                      <option value="all">모든 텍스트 트랙</option>
                      {textTracks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                  </Row>
                </>
              )}
            </div>

            <div className="ex-summary">
              {kind === "video" && (
                <span>
                  {size.width}×{size.height} · {fps}fps · {codec === "h264" ? "H.264" : "HEVC"}
                </span>
              )}
              {kind === "audio" && (
                <span>
                  스테레오 48 kHz · {lossless ? "무손실" : `${bitrate} kbps`} · {audioFormat.toUpperCase()}
                </span>
              )}
              {kind === "subtitle" && <span>자막 {subClips.length}개</span>}
              <span>
                {kind === "video" && `예상 ${fmtSize(estimateSizeMB(project, { resolution, fps, codec, quality, bitrateMbps }, length))} · `}
                길이 {timecode(length, project.fps)}
              </span>
            </div>
            {hasRange && (
              <label className="ex-range">
                <input type="checkbox" checked={useRange} onChange={(e) => setUseRange(e.target.checked)} />
                In/Out 구간만 내보내기
                <span className="muted">
                  {timecode(inPoint ?? 0, project.fps)} – {timecode(outPoint ?? total, project.fps)}
                </span>
              </label>
            )}
            {kind !== "subtitle" && ffmpeg === false && (
              <p className="note danger">FFmpeg를 찾을 수 없어 내보낼 수 없습니다. PATH에 ffmpeg를 설치하세요.</p>
            )}

            <div className="actions">
              <button className="btn-ghost" onClick={close}>
                취소
              </button>
              {/* disabled buttons get no hover events, so the reason tooltip lives on a wrapper */}
              <span className="btn-tip" data-tip={blockReason ?? undefined} data-tip-pos="top-end">
                <button className="btn-export" onClick={confirm} disabled={blockReason != null}>
                  내보내기
                </button>
              </span>
            </div>
          </>
        )}

        {phase === "running" && (
          <div className="ex-status">
            <div className="progress">
              <div className="bar" style={{ width: `${(progress * 100).toFixed(1)}%` }} />
            </div>
            <div className="ex-progress-text">
              <strong>{(progress * 100).toFixed(0)}%</strong>
              <span className="muted">{eta != null ? `남은 시간 약 ${Math.ceil(eta)}초` : "준비 중…"}</span>
            </div>
            {usedEncoder && <p className="muted small">인코더: {usedEncoder}</p>}
            <p className="muted small path">{outPath}</p>
            <div className="actions">
              <button className="btn-ghost" onClick={() => backend.cancelExport()}>
                내보내기 취소
              </button>
            </div>
          </div>
        )}

        {phase === "done" && (
          <div className="ex-status done">
            <CircleCheck size={36} strokeWidth={1.6} />
            <p className="ok">내보내기가 완료되었습니다</p>
            <p className="muted small path">{outPath}</p>
            <div className="actions center-actions">
              <button className="primary btn-wide" onClick={close}>
                닫기
              </button>
            </div>
          </div>
        )}

        {phase === "error" && (
          <div className="ex-status">
            <p className="note danger">
              내보내기에 실패했습니다.{encoder ? " GPU 가속을 끄고 다시 시도해 보세요." : ""}
            </p>
            <pre className="errlog">{error}</pre>
            <div className="actions">
              <button className="btn-ghost" onClick={() => setPhase("settings")}>
                설정으로 돌아가기
              </button>
              <button onClick={close}>닫기</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="ex-row">
      <span className="ex-label">{label}</span>
      <div className="ex-control">{children}</div>
    </div>
  );
}

function Select({
  value,
  onChange,
  disabled,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`ex-select ${disabled ? "disabled" : ""}`}>
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {children}
      </select>
      <ChevronDown size={14} className="chev" />
    </div>
  );
}
