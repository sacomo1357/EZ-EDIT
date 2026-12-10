import { useEffect, useMemo, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Captions, ChevronDown, ChevronRight, Italic, X } from "lucide-react";
import { useStore } from "../store";
import {
  defaultSubtitleImportOptions,
  resolveSubtitleClips,
  type AssStyleCustom,
  type ParsedSubtitleFile,
  type SubtitleImportOptions,
} from "../lib/subtitleImport";
import { timecode } from "../lib/time";
import type { TextAlign, TextProps } from "../types";
import { _t } from "../lib/i18n";

export default function SubtitleImportDialog() {
  const parsed = useStore((s) => s.subtitleImport);
  if (!parsed) return null;
  return <SubtitleImportModal key={`${parsed.fileName}-${parsed.format}`} parsed={parsed} />;
}

function SubtitleImportModal({ parsed }: { parsed: ParsedSubtitleFile }) {
  const project = useStore((s) => s.project);
  const fonts = useStore((s) => s.fonts);
  const addSubtitleClips = useStore((s) => s.addSubtitleClips);
  const notify = useStore((s) => s.notify);

  const defaultFont = useMemo(() => {
    for (const f of ["Malgun Gothic", "맑은 고딕", "Pretendard", "Segoe UI"]) if (fonts.includes(f)) return f;
    return fonts[0] ?? "Malgun Gothic";
  }, [fonts]);

  const overlayTracks = project.tracks.filter((t) => t.kind === "overlay" && !t.locked);
  const [opts, setOpts] = useState<SubtitleImportOptions>(() => {
    const base = defaultSubtitleImportOptions(parsed, defaultFont);
    if (overlayTracks.length) base.trackId = overlayTracks[0].id;
    return base;
  });
  const [editingStyle, setEditingStyle] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStore.setState({ subtitleImport: null });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const resolved = useMemo(() => resolveSubtitleClips(parsed, opts, project, fonts), [parsed, opts, project, fonts]);
  const fontList = fonts.includes(opts.style.fontFamily) ? fonts : [opts.style.fontFamily, ...fonts];

  const patch = (p: Partial<SubtitleImportOptions>) => setOpts((o) => ({ ...o, ...p }));
  const patchStyle = (p: Partial<TextProps>) => setOpts((o) => ({ ...o, style: { ...o.style, ...p } }));
  const patchAssStyle = (name: string, p: Partial<AssStyleCustom>) =>
    setOpts((o) => ({
      ...o,
      assStyles: {
        ...o.assStyles,
        [name]: { ...(o.assStyles[name] ?? { enabled: true }), ...p },
      },
    }));

  const close = () => useStore.setState({ subtitleImport: null });
  const confirm = () => {
    if (!resolved.length) return;
    addSubtitleClips(resolved, {
      trackMode: opts.trackMode,
      trackId: opts.trackId,
      trackName: opts.trackName.trim() || _t("자막"),
    });
    notify(_t("자막 {0}개를 배치했습니다", resolved.length));
    close();
  };

  const showCustomStyle = parsed.format !== "ass" || opts.assStyleMode === "custom";
  const assCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const c of parsed.assCues) map[c.styleName] = (map[c.styleName] ?? 0) + 1;
    return map;
  }, [parsed]);

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal sub-modal" onPointerDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div className="sub-head-title">
            <Captions size={16} />
            <h3>{_t("자막 가져오기 설정")}</h3>
            <span className="sub-badge">{parsed.format.toUpperCase()}</span>
            <span className="muted small ellipsis">{parsed.fileName}</span>
          </div>
          <button className="ibtn" onClick={close} aria-label={_t("닫기")}>
            <X size={16} />
          </button>
        </header>

        <div className="sub-body scroll">
          {/* 요약 정보 */}
          <div className="sub-meta-bar">
            <span>{_t("항목 {0}개", resolved.length)}</span>
            {parsed.format === "ass" && (
              <span>{_t("원본 해상도 {0}×{1} · 스타일 {2}개", parsed.playResX, parsed.playResY, parsed.assStyleOrder.length)}</span>
            )}
            {parsed.format === "lrc" && (parsed.lrcMeta.title || parsed.lrcMeta.artist) && (
              <span>{[parsed.lrcMeta.artist, parsed.lrcMeta.title].filter(Boolean).join(" — ")}</span>
            )}
          </div>

          {/* 1. 트랙 & 위치 */}
          <section className="sub-sec">
            <h4>{_t("트랙 및 배치")}</h4>
            <div className="sub-grid">
              <label className="sub-field">
                <span>{_t("트랙 방식")}</span>
                <select
                  value={opts.trackMode}
                  onChange={(e) => patch({ trackMode: e.target.value as SubtitleImportOptions["trackMode"] })}
                >
                  <option value="new">{_t("새 자막 트랙 만들기")}</option>
                  {overlayTracks.length > 0 && <option value="existing">{_t("기존 오버레이 트랙에 추가")}</option>}
                  {parsed.format === "ass" && parsed.assStyleOrder.length > 1 && (
                    <option value="byStyle">{_t("ASS 스타일별 트랙 분리")}</option>
                  )}
                </select>
              </label>

              {opts.trackMode === "existing" ? (
                <label className="sub-field">
                  <span>{_t("대상 트랙")}</span>
                  <select value={opts.trackId} onChange={(e) => patch({ trackId: e.target.value })}>
                    {overlayTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="sub-field">
                  <span>{_t("트랙 이름")}</span>
                  <input value={opts.trackName} onChange={(e) => patch({ trackName: e.target.value })} spellCheck={false} />
                </label>
              )}

              <label className="sub-field">
                <span>{_t("배치 위치")}</span>
                <select
                  value={opts.posPreset}
                  onChange={(e) => patch({ posPreset: e.target.value as SubtitleImportOptions["posPreset"] })}
                >
                  {parsed.format === "ass" && <option value="auto">{_t("ASS 원본 위치 (\\an / \\pos)")}</option>}
                  <option value="bottom">{_t("하단 자막")}</option>
                  <option value="center">{_t("화면 중앙")}</option>
                  <option value="top">{_t("상단 자막")}</option>
                </select>
              </label>

              <label className="sub-field">
                <span>{_t("Y 미세 조정 (px)")}</span>
                <input
                  type="number"
                  step={10}
                  value={opts.yOffset}
                  onChange={(e) => patch({ yOffset: Number(e.target.value) || 0 })}
                />
              </label>
            </div>
          </section>

          {/* 2-A. LRC 전용 옵션 */}
          {parsed.format === "lrc" && (
            <section className="sub-sec">
              <h4>{_t("LRC 가사 타이밍 · 병합")}</h4>
              <div className="sub-grid">
                <label className="sub-field">
                  <span>{_t("표시 길이 기준")}</span>
                  <select
                    value={opts.lrcEndMode}
                    onChange={(e) => patch({ lrcEndMode: e.target.value as "next" | "fixed" })}
                  >
                    <option value="next">{_t("다음 가사 시작까지")}</option>
                    <option value="fixed">{_t("고정 길이")}</option>
                  </select>
                </label>

                {opts.lrcEndMode === "next" ? (
                  <label className="sub-field">
                    <span>{_t("최대 줄 길이 (초)")}</span>
                    <input
                      type="number"
                      min={0.5}
                      max={60}
                      step={0.5}
                      value={opts.lrcMaxDur}
                      onChange={(e) => patch({ lrcMaxDur: Math.max(0.5, Number(e.target.value) || 0.5) })}
                    />
                  </label>
                ) : (
                  <label className="sub-field">
                    <span>{_t("고정 길이 (초)")}</span>
                    <input
                      type="number"
                      min={0.2}
                      max={30}
                      step={0.2}
                      value={opts.lrcFixedDur}
                      onChange={(e) => patch({ lrcFixedDur: Math.max(0.2, Number(e.target.value) || 0.2) })}
                    />
                  </label>
                )}

                <label className="sub-field">
                  <span>{_t("마지막 줄 길이 (초)")}</span>
                  <input
                    type="number"
                    min={0.5}
                    max={30}
                    step={0.5}
                    value={opts.lrcLastDur}
                    onChange={(e) => patch({ lrcLastDur: Math.max(0.5, Number(e.target.value) || 0.5) })}
                  />
                </label>

                <label className="sub-field">
                  <span>{_t("싱크 오프셋 (ms)")}</span>
                  <input
                    type="number"
                    step={50}
                    value={opts.lrcOffsetMs}
                    onChange={(e) => patch({ lrcOffsetMs: Number(e.target.value) || 0 })}
                  />
                </label>
              </div>
              <div className="sub-checks">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={opts.lrcMergeSameTime}
                    onChange={(e) => patch({ lrcMergeSameTime: e.target.checked })}
                  />{_t("같은 타임스탬프 줄 합치기 (이중 언어 가사 병합)")}</label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={opts.lrcStripKaraoke}
                    onChange={(e) => patch({ lrcStripKaraoke: e.target.checked })}
                  />{_t("단어별 가라오케 태그 (<00:00.00>) 정리")}</label>
              </div>
            </section>
          )}

          {/* 2-B. ASS 전용 옵션 */}
          {parsed.format === "ass" && (
            <section className="sub-sec">
              <h4>{_t("ASS 스타일 · 필터")}</h4>
              <div className="sub-grid">
                <label className="sub-field">
                  <span>{_t("스타일 적용")}</span>
                  <select
                    value={opts.assStyleMode}
                    onChange={(e) => patch({ assStyleMode: e.target.value as "preserve" | "custom" })}
                  >
                    <option value="preserve">{_t("ASS 원본 스타일 유지 (스타일별 개별 수정 가능)")}</option>
                    <option value="custom">{_t("사용자 지정 스타일로 전체 통일")}</option>
                  </select>
                </label>
                {opts.assStyleMode === "preserve" && (
                  <label className="check sub-check-align">
                    <input
                      type="checkbox"
                      checked={opts.assKeepPos}
                      onChange={(e) => patch({ assKeepPos: e.target.checked })}
                    />{_t("ASS 정렬/좌표 (\\an · \\pos) 반영")}</label>
                )}
              </div>

              <div className="ass-style-list">
                {parsed.assStyleOrder.map((name) => {
                  const st = parsed.assStyles[name];
                  const ov = opts.assStyles[name] ?? { enabled: true };
                  const isOpen = editingStyle === name;
                  const count = assCounts[name] ?? 0;
                  return (
                    <div key={name} className={`ass-style-card ${ov.enabled ? "" : "off"}`}>
                      <div className="ass-style-head" onClick={() => setEditingStyle(isOpen ? null : name)}>
                        <input
                          type="checkbox"
                          checked={ov.enabled}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => patchAssStyle(name, { enabled: e.target.checked })}
                        />
                        <span className="swatch-dot" style={{ background: ov.color ?? st.primaryColor }} />
                        <strong>{name}</strong>
                        <span className="muted small">{_t("{0} · {1}개", ov.fontFamily ?? st.fontName, count)}</span>
                        {opts.assStyleMode === "preserve" && (
                          <span className="ass-edit-hint">{isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {_t("개별 지정")}</span>
                        )}
                      </div>
                      {opts.assStyleMode === "preserve" && isOpen && (
                        <div className="ass-style-body">
                          <label className="sub-field">
                            <span>{_t("글꼴")}</span>
                            <select
                              value={ov.fontFamily ?? ""}
                              onChange={(e) => patchAssStyle(name, { fontFamily: e.target.value || undefined })}
                            >
                              <option value="">{_t("ASS 원본 ({0})", st.fontName)}</option>
                              {fonts.map((f) => (
                                <option key={f} value={f}>
                                  {f}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="sub-field">
                            <span>{_t("크기 (px)")}</span>
                            <input
                              type="number"
                              min={8}
                              max={300}
                              placeholder={_t("자동 ({0})", Math.round(st.fontSize * (project.height / Math.max(1, parsed.playResY)) * 0.85))}
                              value={ov.fontSize ?? ""}
                              onChange={(e) =>
                                patchAssStyle(name, { fontSize: e.target.value ? Math.max(8, Number(e.target.value)) : undefined })
                              }
                            />
                          </label>
                          <label className="sub-field">
                            <span>{_t("글자색")}</span>
                            <div className="sub-color-row">
                              <input
                                type="color"
                                value={ov.color ?? st.primaryColor}
                                onChange={(e) => patchAssStyle(name, { color: e.target.value })}
                              />
                              {ov.color && (
                                <button className="link" onClick={() => patchAssStyle(name, { color: undefined })}>
                                  {_t("원본")}</button>
                              )}
                            </div>
                          </label>
                          <label className="sub-field">
                            <span>{_t("외곽선")}</span>
                            <div className="sub-color-row">
                              <input
                                type="color"
                                value={ov.strokeColor ?? st.outlineColor}
                                onChange={(e) => patchAssStyle(name, { strokeColor: e.target.value })}
                              />
                              <input
                                type="number"
                                min={0}
                                max={40}
                                step={1}
                                placeholder={_t("두께")}
                                value={ov.strokeWidth ?? ""}
                                onChange={(e) =>
                                  patchAssStyle(name, {
                                    strokeWidth: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)),
                                  })
                                }
                              />
                            </div>
                          </label>
                          <label className="sub-field">
                            <span>{_t("위치 지정")}</span>
                            <select
                              value={ov.posPreset ?? "ass"}
                              onChange={(e) =>
                                patchAssStyle(name, { posPreset: e.target.value as AssStyleCustom["posPreset"] })
                              }
                            >
                              <option value="ass">{_t("공통 설정 따름")}</option>
                              <option value="bottom">{_t("하단")}</option>
                              <option value="center">{_t("중앙")}</option>
                              <option value="top">{_t("상단")}</option>
                            </select>
                          </label>
                          <label className="sub-field">
                            <span>{_t("정렬")}</span>
                            <select
                              value={ov.align ?? ""}
                              onChange={(e) => patchAssStyle(name, { align: (e.target.value || undefined) as TextAlign | undefined })}
                            >
                              <option value="">{_t("ASS 원본")}</option>
                              <option value="left">{_t("왼쪽")}</option>
                              <option value="center">{_t("가운데")}</option>
                              <option value="right">{_t("오른쪽")}</option>
                            </select>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 3. 사용자 지정 스타일 */}
          {showCustomStyle && (
            <section className="sub-sec">
              <h4>{_t("자막 스타일 지정")}</h4>
              <div className="sub-grid">
                <label className="sub-field">
                  <span>{_t("글꼴")}</span>
                  <select value={opts.style.fontFamily} onChange={(e) => patchStyle({ fontFamily: e.target.value })}>
                    {fontList.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="sub-field">
                  <span>{_t("크기 (px)")}</span>
                  <input
                    type="number"
                    min={8}
                    max={300}
                    value={opts.style.fontSize}
                    onChange={(e) => patchStyle({ fontSize: Math.max(8, Number(e.target.value) || 64) })}
                  />
                </label>

                <label className="sub-field">
                  <span>{_t("글자색 · 서식")}</span>
                  <div className="sub-color-row">
                    <input type="color" value={opts.style.color} onChange={(e) => patchStyle({ color: e.target.value })} />
                    <button className={opts.style.bold ? "active" : ""} onClick={() => patchStyle({ bold: !opts.style.bold })} title={_t("굵게")}>
                      <Bold size={14} />
                    </button>
                    <button className={opts.style.italic ? "active" : ""} onClick={() => patchStyle({ italic: !opts.style.italic })} title={_t("기울임")}>
                      <Italic size={14} />
                    </button>
                    {(
                      [
                        ["left", AlignLeft],
                        ["center", AlignCenter],
                        ["right", AlignRight],
                      ] as const
                    ).map(([al, Icon]) => (
                      <button
                        key={al}
                        className={opts.style.align === al ? "active" : ""}
                        onClick={() => patchStyle({ align: al })}
                        title={al}
                      >
                        <Icon size={14} />
                      </button>
                    ))}
                  </div>
                </label>

                <label className="sub-field">
                  <span>{_t("외곽선 색 · 두께")}</span>
                  <div className="sub-color-row">
                    <input type="color" value={opts.style.strokeColor} onChange={(e) => patchStyle({ strokeColor: e.target.value })} />
                    <input
                      type="number"
                      min={0}
                      max={40}
                      value={opts.style.strokeWidth}
                      onChange={(e) => patchStyle({ strokeWidth: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </label>

                <label className="sub-field">
                  <span>{_t("배경 상자")}</span>
                  <div className="sub-color-row">
                    <input
                      type="checkbox"
                      checked={opts.style.bgEnabled}
                      onChange={(e) => patchStyle({ bgEnabled: e.target.checked })}
                    />
                    <input
                      type="color"
                      disabled={!opts.style.bgEnabled}
                      value={opts.style.bgColor}
                      onChange={(e) => patchStyle({ bgColor: e.target.value })}
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      disabled={!opts.style.bgEnabled}
                      value={Math.round(opts.style.bgOpacity * 100)}
                      onChange={(e) => patchStyle({ bgOpacity: Math.min(1, Math.max(0, Number(e.target.value) / 100)) })}
                      title={_t("투명도 %")}
                    />
                  </div>
                </label>

                <label className="sub-field">
                  <span>{_t("곡선 (%)")}</span>
                  <input
                    type="number"
                    min={-100}
                    max={100}
                    step={5}
                    value={opts.style.curve ?? 0}
                    onChange={(e) => patchStyle({ curve: Math.min(100, Math.max(-100, Number(e.target.value) || 0)) })}
                  />
                </label>
              </div>
              <div className="sub-checks">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!opts.style.shadowEnabled}
                    onChange={(e) => patchStyle({ shadowEnabled: e.target.checked })}
                  />{_t("그림자 사용")}</label>
              </div>
            </section>
          )}

          {/* 4. 미리보기 */}
          <section className="sub-sec">
            <h4>{_t("미리보기 ({0}개 중 상위 {1}개)", resolved.length, Math.min(5, resolved.length))}</h4>
            {resolved.length === 0 ? (
              <p className="note danger">{_t("배치할 자막이 없습니다. 옵션이나 스타일 필터를 확인하세요.")}</p>
            ) : (
              <ul className="sub-preview">
                {resolved.slice(0, 5).map((c, idx) => (
                  <li key={idx}>
                    <span className="sub-pv-time">
                      {timecode(c.start, project.fps)} – {timecode(c.start + c.duration, project.fps)}
                    </span>
                    {c.trackGroup && <em className="sub-pv-style">{c.trackGroup}</em>}
                    <span className="sub-pv-text" style={{ color: c.text.color }}>
                      {c.text.text.replace(/\n/g, " / ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="actions sub-actions">
          <button className="btn-ghost" onClick={close}>
            {_t("취소")}</button>
          <button className="btn-export" onClick={confirm} disabled={resolved.length === 0}>{_t("자막 {0}개 배치", resolved.length)}</button>
        </footer>
      </div>
    </div>
  );
}
