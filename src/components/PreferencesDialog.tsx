import { useEffect, useRef, useState } from "react";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { ChevronDown, ChevronRight, Cpu, ExternalLink, FileText, FolderOpen, Info, Keyboard, Plus, Puzzle, RefreshCw, Scissors, Search, Settings as Cog, Trash2, TriangleAlert, X } from "lucide-react";
import { usePlugins } from "../lib/plugins/registry";
import type { PluginInfo } from "../lib/plugins/registry";
import { createPluginTemplate, extensionDir, reloadPlugins, removePlugin, rescanPlugins, setPluginEnabled, writePluginGuides } from "../lib/plugins/host";
import { useStore } from "../store";
import { backend, inTauri } from "../lib/backend";
import { afterCacheCleared, recheckFfmpeg } from "../lib/actions";
import { resetBindings } from "../lib/shortcuts";
import { ACCENTS, patchSettings, resetSettings, useSettings } from "../lib/settings";
import type { AccentId, Settings } from "../lib/settings";
import { scanExtensions, useExtensions } from "../lib/extensions";
import { RELEASES_URL, REPO_URL, appVersion, checkForUpdate, useUpdate } from "../lib/update";
import ShortcutsPanel from "./ShortcutsDialog";
import { LANGS, _t, lang, setLang } from "../lib/i18n";

type TabId = "general" | "performance" | "editing" | "plugins" | "shortcuts" | "program";

const TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
  { id: "general", label: _t("일반"), icon: <Cog size={15} /> },
  { id: "performance", label: _t("성능"), icon: <Cpu size={15} /> },
  { id: "editing", label: _t("편집"), icon: <Scissors size={15} /> },
  { id: "plugins", label: _t("플러그인"), icon: <Puzzle size={15} /> },
  { id: "shortcuts", label: _t("단축키"), icon: <Keyboard size={15} /> },
  { id: "program", label: _t("프로그램"), icon: <Info size={15} /> },
];

/** 환경설정: every app-wide option, in six tabs. Changes apply (and are saved) immediately. */
export default function PreferencesDialog() {
  const openNow = useStore((s) => s.prefsOpen);
  const tab = useStore((s) => s.prefsTab) as TabId;

  useEffect(() => {
    if (!openNow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStore.setState({ prefsOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openNow]);

  if (!openNow) return null;
  const close = () => useStore.setState({ prefsOpen: false });

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal prefs-modal" onPointerDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>{_t("환경설정")}</h3>
          <button className="ibtn" onClick={close} aria-label={_t("닫기")}>
            <X size={16} />
          </button>
        </header>
        <div className="prefs-main">
          <nav className="prefs-nav">
            {TABS.map((t) => (
              <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => useStore.setState({ prefsTab: t.id })}>
                {t.icon}
                {t.label}
              </button>
            ))}
          </nav>
          <div className={`prefs-body ${tab === "shortcuts" ? "flush" : ""}`}>
            {tab === "general" && <General />}
            {tab === "performance" && <Performance />}
            {tab === "editing" && <Editing />}
            {tab === "plugins" && <Plugins />}
            {tab === "shortcuts" && <ShortcutsPanel />}
            {tab === "program" && <Program />}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- building blocks ---------- */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="pf-sec">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function Row({ label, hint, soon, children }: { label: string; hint?: string; soon?: boolean; children: React.ReactNode }) {
  return (
    <div className={`pf-row ${soon ? "soon" : ""}`}>
      <div className="pf-label">
        {label}
        {soon && <em>{_t("준비 중")}</em>}
        {hint && <small>{hint}</small>}
      </div>
      <div className="pf-ctl">{children}</div>
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button className={`pf-switch ${on ? "on" : ""}`} role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="track">
        <span />
      </span>
      {label && <span className="txt">{label}</span>}
    </button>
  );
}

function Pick<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { v: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <select
      className="pf-select"
      value={String(value)}
      disabled={disabled}
      onChange={(e) => onChange((typeof value === "number" ? Number(e.target.value) : e.target.value) as T)}
    >
      {options.map((o) => (
        <option key={String(o.v)} value={String(o.v)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function PathField({
  value,
  onChange,
  placeholder,
  kind = "dir",
  title,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  kind?: "dir" | "file";
  title: string;
}) {
  const browse = async () => {
    const picked = await open(kind === "dir" ? { directory: true, multiple: false, title, defaultPath: value || undefined } : { multiple: false, title });
    if (picked && !Array.isArray(picked)) onChange(picked);
  };
  return (
    <div className="pf-path">
      <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      <button onClick={() => void browse()} title={_t("찾아보기")}>
        <FolderOpen size={14} />
      </button>
      {value && (
        <button onClick={() => onChange("")} title={_t("기본값으로")} aria-label={_t("지우기")}>
          <X size={13} />
        </button>
      )}
    </div>
  );
}

function Num({ value, onChange, min, max, step = 1, unit }: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; unit: string }) {
  return (
    <div className="pf-num">
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      <span>{unit}</span>
    </div>
  );
}

const set = (p: Partial<Settings>) => patchSettings(p);

/* ---------- 일반 ---------- */

function General() {
  const s = useSettings();
  const notify = useStore((x) => x.notify);
  return (
    <>
      <Section title={_t("언어 및 화면")}>
        <Row label={_t("표시 언어")} hint={_t("앱 표시 언어를 고릅니다. 바꾸면 앱이 다시 불러와집니다")}>
          <Pick value={lang} options={LANGS.map((l) => ({ v: l.code, label: l.name }))} onChange={(v) => setLang(v)} />
        </Row>
        <Row label={_t("UI 배율")} hint={_t("창이 작으면 배율을 낮춰야 화면이 잘리지 않습니다")}>
          <Pick
            value={s.uiScale}
            options={[100, 110, 125, 150].map((v) => ({ v, label: `${v}%` }))}
            onChange={(v) => set({ uiScale: v })}
          />
        </Row>
        <Row label={_t("포인트 컬러")}>
          <div className="pf-swatches">
            {(Object.keys(ACCENTS) as AccentId[]).map((id) => (
              <button
                key={id}
                className={s.accent === id ? "on" : ""}
                style={{ background: ACCENTS[id].main }}
                title={ACCENTS[id].label}
                aria-label={ACCENTS[id].label}
                onClick={() => set({ accent: id })}
              />
            ))}
          </div>
        </Row>
      </Section>

      <Section title={_t("기본 경로")}>
        <Row label={_t("프로젝트 저장 폴더")} hint={_t("저장·열기 창이 처음 보여 주는 폴더")}>
          <PathField value={s.projectDir} onChange={(v) => set({ projectDir: v })} placeholder={_t("마지막으로 쓴 폴더")} title={_t("프로젝트 기본 폴더")} />
        </Row>
        <Row label={_t("내보내기 폴더")} hint={_t("내보내기 저장 창이 처음 보여 주는 폴더")}>
          <PathField value={s.exportDir} onChange={(v) => set({ exportDir: v })} placeholder={_t("마지막으로 쓴 폴더")} title={_t("내보내기 기본 폴더")} />
        </Row>
      </Section>

      <Section title={_t("자동 저장")}>
        <Row label={_t("자동 저장")} hint={_t("저장된 프로젝트는 그 파일에, 새 프로젝트는 임시 슬롯에 저장합니다")}>
          <Switch on={s.autosaveOn} onChange={(v) => set({ autosaveOn: v })} label={s.autosaveOn ? _t("켜짐") : _t("꺼짐")} />
        </Row>
        <Row label={_t("저장 주기")}>
          <Pick
            value={s.autosaveMin}
            disabled={!s.autosaveOn}
            options={[1, 3, 5, 10, 15].map((v) => ({ v, label: _t("{0}분마다", v) }))}
            onChange={(v) => set({ autosaveMin: v })}
          />
        </Row>
        <Row label={_t("최대 백업 파일 수")} hint={_t("자동 저장 때마다 프로젝트별로 백업을 남기고 오래된 것부터 지웁니다")}>
          <div className="pf-inline">
            <Pick
              value={s.backupKeep}
              disabled={!s.autosaveOn}
              options={[
                { v: 0, label: _t("백업 안 함") },
                ...[3, 5, 10, 20, 50].map((v) => ({ v, label: _t("{0}개", v) })),
              ]}
              onChange={(v) => set({ backupKeep: v })}
            />
            <button
              className="pf-btn"
              disabled={!inTauri}
              onClick={() => void backend.backupsDir().then(backend.openTarget).catch((e) => notify(_t("열 수 없습니다: {0}", e), "error"))}
            >
              <FolderOpen size={13} /> {_t("백업 폴더")}</button>
          </div>
        </Row>
      </Section>

      <Section title={_t("시작 시 동작")}>
        <Row label={_t("프로그램을 켜면")}>
          <Pick
            value={s.startup}
            options={[
              { v: "home", label: _t("홈 화면 열기") },
              { v: "last", label: _t("마지막 프로젝트 자동 열기") },
              { v: "new", label: _t("새 프로젝트 바로 시작") },
            ]}
            onChange={(v) => set({ startup: v })}
          />
        </Row>
      </Section>
    </>
  );
}

/* ---------- 성능 ---------- */

const fmtBytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

function Performance() {
  const s = useSettings();
  const hw = useStore((x) => x.hwEncoders);
  const notify = useStore((x) => x.notify);
  const [info, setInfo] = useState<{ bytes: number; files: number; dir: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    if (inTauri) backend.cacheInfo().then(setInfo).catch(() => setInfo(null));
  };
  useEffect(refresh, [s.cacheDir, s.proxyDir]);

  const clear = async () => {
    const ok = await ask(_t("프록시·필름스트립·파형 캐시를 모두 지울까요?\n열려 있는 프로젝트에 필요한 파일은 자동으로 다시 만들어집니다."), {
      title: "EZ EDIT",
      kind: "warning",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const freed = await backend.pruneCache(0, 0, true);
      afterCacheCleared();
      notify(_t("캐시 {0}를 비웠습니다", fmtBytes(freed)));
    } catch (e) {
      notify(_t("캐시를 비우지 못했습니다: {0}", e), "error");
    } finally {
      setBusy(false);
      refresh();
    }
  };

  return (
    <>
      <Section title={_t("하드웨어 가속")}>
        <Row label={_t("GPU 인코딩·디코딩")} hint={_t("내보내기 시 GPU로 디코딩·인코딩해 속도를 높입니다")}>
          <Switch on={s.hwAccel} onChange={(v) => set({ hwAccel: v })} label={s.hwAccel ? _t("사용") : _t("사용 안 함")} />
        </Row>
        <Row label={_t("선호 GPU 인코더")} hint={hw == null ? _t("그래픽카드 인코더를 확인하는 중…") : hw.length ? _t("이 PC에서 동작: {0}", hw.join(", ")) : _t("이 PC에서 동작하는 GPU 인코더가 없습니다")}>
          <Pick
            value={s.hwVendor}
            disabled={!s.hwAccel}
            options={[
              { v: "auto", label: _t("자동") },
              { v: "nvenc", label: "NVIDIA (NVENC)" },
              { v: "qsv", label: "Intel (Quick Sync)" },
              { v: "amf", label: "AMD (AMF)" },
            ]}
            onChange={(v) => set({ hwVendor: v })}
          />
        </Row>
      </Section>

      <Section title={_t("캐시 관리")}>
        <Row label={_t("캐시 폴더")} hint={_t("새로 만드는 파일부터 이 폴더에 저장됩니다 (기존 파일은 옮기지 않습니다)")}>
          <PathField value={s.cacheDir} onChange={(v) => set({ cacheDir: v })} placeholder={_t("앱 기본 캐시 폴더")} title={_t("캐시 폴더")} />
        </Row>
        <Row label={_t("사용량")} hint={info?.dir}>
          <div className="pf-inline">
            <span className="pf-value">{info ? _t("{0} · 파일 {1}개", fmtBytes(info.bytes), info.files) : "—"}</span>
            <button className="pf-btn danger" disabled={busy || !inTauri} onClick={() => void clear()}>
              <Trash2 size={13} /> {_t("지금 비우기")}</button>
          </div>
        </Row>
        <Row label={_t("최대 캐시 용량")} hint={_t("넘으면 오래된 파일부터 지웁니다")}>
          <Pick
            value={s.cacheMaxGB}
            options={[{ v: 0, label: _t("제한 없음") }, ...[5, 10, 20, 50, 100].map((v) => ({ v, label: `${v} GB` }))]}
            onChange={(v) => set({ cacheMaxGB: v })}
          />
        </Row>
        <Row label={_t("오래된 캐시 자동 삭제")}>
          <Pick
            value={s.cacheMaxDays}
            options={[{ v: 0, label: _t("삭제 안 함") }, ...[7, 14, 30, 90].map((v) => ({ v, label: _t("{0}일 지나면", v) }))]}
            onChange={(v) => set({ cacheMaxDays: v })}
          />
        </Row>
      </Section>

      <Section title={_t("프록시")}>
        <Row label={_t("프록시 자동 생성")} hint={_t("4K 이상 영상을 불러올 때 편집용 저해상도 파일을 만듭니다")}>
          <Switch on={s.proxyAuto} onChange={(v) => set({ proxyAuto: v })} label={s.proxyAuto ? _t("사용") : _t("사용 안 함")} />
        </Row>
        <Row label={_t("프록시 해상도")} hint={_t("이후 새로 만드는 프록시부터 적용됩니다")}>
          <Pick
            value={s.proxySide}
            options={[
              { v: 540, label: _t("540p (가볍게, 기본)") },
              { v: 720, label: "720p" },
              { v: 1080, label: "1080p" },
            ]}
            onChange={(v) => set({ proxySide: v })}
          />
        </Row>
        <Row label={_t("프록시 저장 폴더")}>
          <PathField value={s.proxyDir} onChange={(v) => set({ proxyDir: v })} placeholder={_t("캐시 폴더 안")} title={_t("프록시 폴더")} />
        </Row>
      </Section>

      <Section title={_t("리소스 제한")}>
        <Row label={_t("최대 RAM 사용량")} soon hint={_t("웹뷰 메모리는 앱이 직접 제한할 수 없어 아직 지원하지 않습니다")}>
          <Pick value={80 as number} disabled options={[{ v: 80, label: _t("제한 없음") }]} onChange={() => {}} />
        </Row>
        <Row label={_t("미리보기 재생 화질")} soon>
          <Pick value={"full" as string} disabled options={[{ v: "full", label: _t("원본") }]} onChange={() => {}} />
        </Row>
      </Section>
    </>
  );
}

/* ---------- 편집 ---------- */

function Editing() {
  const s = useSettings();
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);

  useEffect(() => {
    let alive = true;
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((all) => {
        if (!alive) return;
        const outs = all.filter((d) => d.kind === "audiooutput" && d.deviceId !== "default" && d.deviceId !== "communications");
        setDevices(outs.map((d, i) => ({ id: d.deviceId, label: d.label || _t("출력 장치 {0}", i + 1) })));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <Section title={_t("새 프로젝트 기본값")}>
        <Row label={_t("해상도")}>
          <Pick value={s.newRes} options={[{ v: 1080, label: "1080p (Full HD)" }, { v: 2160, label: "4K (2160p)" }]} onChange={(v) => set({ newRes: v })} />
        </Row>
        <Row label={_t("프레임 레이트")}>
          <Pick value={s.newFps} options={([24, 25, 30, 50, 60] as const).map((v) => ({ v, label: `${v} fps` }))} onChange={(v) => set({ newFps: v })} />
        </Row>
        <Row label={_t("화면 비율")} hint={_t("홈 화면의 '새로 만들기'에 쓰입니다")}>
          <Pick
            value={s.newAspect}
            options={[
              { v: "16:9", label: _t("가로 16:9") },
              { v: "9:16", label: _t("세로 9:16") },
              { v: "1:1", label: _t("정사각 1:1") },
            ]}
            onChange={(v) => set({ newAspect: v })}
          />
        </Row>
      </Section>

      <Section title={_t("기본 지속 시간")}>
        <Row label={_t("이미지")}>
          <Num value={s.imageSec} min={0.5} max={60} step={0.5} unit={_t("초")} onChange={(v) => set({ imageSec: v })} />
        </Row>
        <Row label={_t("텍스트")}>
          <Num value={s.textSec} min={0.5} max={60} step={0.5} unit={_t("초")} onChange={(v) => set({ textSec: v })} />
        </Row>
        <Row label={_t("전환 효과")}>
          <Num value={s.transSec} min={0.1} max={5} step={0.1} unit={_t("초")} onChange={(v) => set({ transSec: Math.round(v * 10) / 10 })} />
        </Row>
      </Section>

      <Section title={_t("타임라인 동작")}>
        <Row label={_t("메인 트랙 자석 기본값")} hint={_t("다음 실행부터 적용됩니다")}>
          <Switch on={s.magnetDefault} onChange={(v) => set({ magnetDefault: v })} label={s.magnetDefault ? _t("켜짐") : _t("꺼짐")} />
        </Row>
        <Row label={_t("자동 스냅 기본값")} hint={_t("다음 실행부터 적용됩니다")}>
          <Switch on={s.snapDefault} onChange={(v) => set({ snapDefault: v })} label={s.snapDefault ? _t("켜짐") : _t("꺼짐")} />
        </Row>
        <Row label={_t("재생 중 타임라인 스크롤")}>
          <Pick
            value={s.follow}
            options={[
              { v: "page", label: _t("페이지 넘김") },
              { v: "smooth", label: _t("부드러운 이동") },
              { v: "off", label: _t("따라가지 않음") },
            ]}
            onChange={(v) => set({ follow: v })}
          />
        </Row>
        <Row label={_t("마우스 휠")} hint={_t("Alt/Shift + 휠은 항상 좌우 스크롤")}>
          <Pick
            value={s.wheel}
            options={[
              { v: "scroll", label: _t("스크롤 (Ctrl+휠: 확대·축소)") },
              { v: "zoom", label: _t("확대·축소 (Ctrl+휠: 좌우 스크롤)") },
            ]}
            onChange={(v) => set({ wheel: v })}
          />
        </Row>
      </Section>

      <Section title={_t("오디오 장치")}>
        <Row label={_t("출력 장치")} hint={_t("미리보기 소리가 나오는 장치")}>
          <Pick
            value={s.audioDevice}
            options={[{ v: "", label: _t("시스템 기본 장치") }, ...devices.map((d) => ({ v: d.id, label: d.label }))]}
            onChange={(v) => set({ audioDevice: v })}
          />
        </Row>
        <Row label={_t("샘플레이트")} hint={_t("다시 시작한 뒤 적용됩니다")}>
          <Pick
            value={s.sampleRate}
            options={[
              { v: 0, label: _t("시스템 기본값") },
              { v: 44100, label: "44.1 kHz" },
              { v: 48000, label: "48 kHz" },
            ]}
            onChange={(v) => set({ sampleRate: v })}
          />
        </Row>
      </Section>
    </>
  );
}

/* ---------- 플러그인 ---------- */

/** Where the backend found ffmpeg / ffprobe (see `ffmpeg_status` in lib.rs). */
const BIN_SOURCE_LABEL = {
  bundled: _t("앱에 내장"),
  custom: _t("사용자 지정 경로"),
  env: _t("환경 변수"),
  path: _t("시스템 PATH"),
} as const;

const STATE_LABEL = { off: _t("꺼짐"), loading: _t("불러오는 중…"), on: _t("켜짐"), error: _t("오류") } as const;

function Plugins() {
  const s = useSettings();
  const ext = useExtensions();
  const plugins = usePlugins((x) => x.plugins);
  const ffmpeg = useStore((x) => x.ffmpegVersion);
  const bins = useStore((x) => x.ffmpegStatus);
  const notify = useStore((x) => x.notify);
  const engineLabel =
    ffmpeg === false
      ? _t("FFmpeg 없음")
      : bins && (bins.ffmpeg.source !== "bundled" || bins.ffprobe.source !== "bundled")
        ? _t("FFmpeg 외부 경로")
        : _t("FFmpeg 내장됨");

  const [dir, setDir] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [advOpen, setAdvOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const firstRun = useRef(true);

  useEffect(() => {
    void extensionDir()
      .then(setDir)
      .catch(() => setDir(""));
  }, [s.extDir]);

  useEffect(() => {
    void scanExtensions();
    // the list shown here: a plain rescan when the tab opens, a full reload when the folder is changed
    if (firstRun.current) {
      firstRun.current = false;
      void rescanPlugins().catch(() => {});
    } else void reloadPlugins().catch(() => {});
  }, [s.extDir]);

  const fail = (e: unknown) => notify(String(e instanceof Error ? e.message : e), "error");

  const toggle = async (p: PluginInfo, on: boolean) => {
    if (on && !s.pluginsOn.includes(p.id)) {
      const ok = await ask(
        _t("“{0}” 플러그인을 켤까요?\n\n플러그인은 EZ EDIT와 같은 권한으로 실행됩니다. 컴퓨터의 파일을 읽고 쓰거나 프로젝트를 바꿀 수 있으니, 출처를 아는 플러그인만 켜세요.", p.name),
        { title: _t("플러그인 켜기"), kind: "warning" },
      );
      if (!ok) return;
    }
    await setPluginEnabled(p.id, on).catch(fail);
  };

  const openFolder = async () => {
    try {
      const d = await extensionDir();
      await backend.makeDir(d);
      await backend.openTarget(d);
    } catch (e) {
      fail(e);
    }
  };

  const reload = async () => {
    setBusy(true);
    try {
      await reloadPlugins();
      notify(_t("플러그인을 다시 불러왔습니다"));
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  const guides = async () => {
    try {
      const d = await extensionDir();
      await backend.makeDir(d);
      await writePluginGuides(d);
      notify(_t("PLUGIN_GUIDE.md 와 ezedit-plugin.d.ts 를 플러그인 폴더에 만들었습니다"));
      await backend.openTarget(d).catch(() => {});
    } catch (e) {
      fail(e);
    }
  };

  const create = async () => {
    setBusy(true);
    try {
      const r = await createPluginTemplate(name || "my-plugin");
      setName("");
      setCreating(false);
      await rescanPlugins();
      notify(_t("플러그인 “{0}”을(를) 만들었습니다 — 목록에서 켜고 index.js 를 고쳐 보세요", r.id));
      await backend.openTarget(r.dir).catch(() => {});
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  const remove = async (p: PluginInfo) => {
    const ok = await ask(_t("“{0}” 플러그인을 삭제할까요?\n플러그인 폴더와 파일이 영구적으로 삭제됩니다.", p.name), {
      title: _t("플러그인 삭제"),
      kind: "warning",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await removePlugin(p);
      if (expandedId === p.id) setExpandedId(null);
      notify(_t("플러그인 “{0}”을(를) 삭제했습니다", p.name));
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };

  const applyBins = async () => {
    setChecking(true);
    await recheckFfmpeg();
    setChecking(false);
  };

  const q = query.trim().toLowerCase();
  const visible = q
    ? plugins.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.description.toLowerCase().includes(q))
    : plugins;

  return (
    <div className="pl-tab">
      {/* 최상단: 검색창(좌) + 폴더 열기 / 다시 불러오기 / + 새 플러그인(우) */}
      <div className="pl-topbar">
        <div className="pl-search">
          <Search size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={_t("플러그인 검색…")} spellCheck={false} />
          {query && (
            <button className="pl-clear" onClick={() => setQuery("")} aria-label={_t("검색어 지우기")}>
              <X size={13} />
            </button>
          )}
        </div>
        <div className="pl-actions">
          <button className="pf-btn" disabled={!inTauri} onClick={() => void openFolder()} title={_t("플러그인 폴더 열기")}>
            <FolderOpen size={13} /> {_t("폴더 열기")}</button>
          <button className="pf-btn" disabled={busy || !inTauri} onClick={() => void reload()} title={_t("플러그인 다시 불러오기")}>
            <RefreshCw size={13} className={busy ? "spin" : ""} /> {_t("다시 불러오기")}</button>
          <button className={`pf-btn ${creating ? "active" : ""}`} disabled={!inTauri} onClick={() => setCreating((v) => !v)} title={_t("새 플러그인 만들기")}>
            <Plus size={13} /> {_t("새 플러그인")}</button>
        </div>
      </div>

      {creating && (
        <div className="pl-create-bar">
          <input
            className="pf-text"
            value={name}
            autoFocus
            placeholder={_t("새 플러그인 이름 (예: my-effect)")}
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !busy) void create();
              if (e.key === "Escape") {
                setCreating(false);
                setName("");
              }
            }}
          />
          <button className="pf-btn primary-sm" disabled={busy || !inTauri} onClick={() => void create()}>
            {_t("만들기")}</button>
          <button
            className="pf-btn"
            onClick={() => {
              setCreating(false);
              setName("");
            }}
          >
            {_t("취소")}</button>
        </div>
      )}

      {/* 중앙 메인: 가로형 플러그인 카드 리스트 */}
      {plugins.length === 0 ? (
        <div className="pl-empty">
          <p>{_t("설치된 플러그인이 없습니다.")}</p>
          <small>{_t("우측 상단 ‘+ 새 플러그인’으로 예제를 만들거나, 플러그인 폴더에 추가한 뒤 ‘다시 불러오기’를 누르세요.")}</small>
        </div>
      ) : visible.length === 0 ? (
        <div className="pl-empty">
          <p>{_t("“{0}”에 해당하는 플러그인이 없습니다.", query)}</p>
        </div>
      ) : (
        <ul className="pl-cards">
          {visible.map((p) => {
            const on = s.pluginsOn.includes(p.id);
            const open = expandedId === p.id;
            return (
              <li key={p.id} className={`pl-card ${p.state} ${open ? "open" : ""}`}>
                <div className="pl-card-head" onClick={() => setExpandedId(open ? null : p.id)}>
                  <div className="pl-card-left">
                    <input
                      type="checkbox"
                      className="pl-check"
                      checked={on}
                      disabled={busy}
                      aria-label={_t("{0} 활성화", p.name)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => void toggle(p, e.target.checked)}
                    />
                    <span className="pl-name">{p.name}</span>
                    {p.state === "error" && <em className="pl-state error">{_t("오류")}</em>}
                    {p.state === "loading" && <em className="pl-state">{_t("불러오는 중…")}</em>}
                  </div>
                  <span className="pl-ver">v{p.version}</span>
                </div>
                {open && (
                  <div className="pl-card-body">
                    <p className="pl-desc">{p.description || _t("설명이 없습니다.")}</p>
                    <div className="pl-meta">
                      <span>ID: {p.id}</span>
                      {p.author && <span>{_t("제작자: {0}", p.author)}</span>}
                      <span>{_t("상태: {0}", STATE_LABEL[p.state])}</span>
                    </div>
                    {p.error && <div className="pf-err">{p.error}</div>}
                    <div className="pl-card-foot">
                      <button className="pf-btn" disabled={!inTauri} onClick={() => void backend.openTarget(p.dir).catch(fail)}>
                        <FolderOpen size={13} /> {_t("폴더 열기")}</button>
                      <button className="pf-btn danger" disabled={busy || !inTauri} onClick={() => void remove(p)}>
                        <Trash2 size={13} /> {_t("삭제")}</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <p className="pf-hint warn">
        <TriangleAlert size={13} /> {_t("플러그인은 앱과 같은 권한으로 실행됩니다. 출처를 아는 플러그인만 켜세요.")}</p>

      {/* 하단: 고급 / 개발자 설정 아코디언 (기본 접힘) */}
      <div className="pf-accordion">
        <button className="pf-accordion-head" onClick={() => setAdvOpen((v) => !v)} aria-expanded={advOpen}>
          {advOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span>{_t("고급 / 개발자 설정")}</span>
          <small>
            {s.pluginDev ? _t("개발자 모드 켜짐 · ") : ""}{_t("LUT {0}개 ·", ext.luts.length)} {engineLabel}
          </small>
        </button>
        {advOpen && (
          <div className="pf-accordion-body">
            <Section title={_t("개발자 설정")}>
              <Row label={_t("개발자 모드")} hint={_t("플러그인 파일이 바뀌면 자동으로 다시 불러옵니다")}>
                <Switch on={s.pluginDev} onChange={(v) => set({ pluginDev: v })} />
              </Row>
              <Row label={_t("가이드 파일")} hint={_t("PLUGIN_GUIDE.md와 ezedit-plugin.d.ts를 플러그인 폴더에 만듭니다")}>
                <button className="pf-btn" disabled={!inTauri} onClick={() => void guides()}>
                  <FileText size={13} /> {_t("가이드 파일 만들기")}</button>
              </Row>
              <Row label={_t("플러그인 폴더")} hint={_t("아래 ‘확장 폴더 경로’를 바꾸면 이 위치도 바뀝니다")}>
                <span className="pf-value ellipsis" title={dir}>
                  {dir || "—"}
                </span>
              </Row>
            </Section>

            <Section title={_t("확장 폴더 · LUT")}>
              <Row label={_t("확장 폴더 경로")} hint={_t("플러그인과 .cube / .3dl LUT(하위 3단계까지)를 이 폴더에서 찾습니다. 비워 두면 앱의 기본 plugins 폴더를 씁니다")}>
                <PathField value={s.extDir} onChange={(v) => set({ extDir: v })} placeholder={_t("앱 기본 plugins 폴더")} title={_t("확장 폴더")} />
              </Row>
              <div className="pf-listhead">
                <span>{_t("LUT {0}개", ext.luts.length)}</span>
                <button className="pf-btn" disabled={ext.scanning} onClick={() => void scanExtensions()}>
                  <RefreshCw size={13} className={ext.scanning ? "spin" : ""} /> {_t("다시 스캔")}</button>
              </div>
              {ext.error && <p className="pf-err">{ext.error}</p>}
              {ext.luts.length > 0 && (
                <ul className="pf-list">
                  {ext.luts.map((l) => {
                    const on = !s.extDisabled.includes(l.path);
                    return (
                      <li key={l.path}>
                        <span className="ellipsis" title={l.path}>
                          {l.name}
                        </span>
                        <small>LUT</small>
                        <Switch on={on} onChange={(v) => set({ extDisabled: v ? s.extDisabled.filter((p) => p !== l.path) : [...s.extDisabled, l.path] })} />
                      </li>
                    );
                  })}
                </ul>
              )}
              {!ext.scanning && !ext.error && ext.luts.length === 0 && <p className="pf-hint">{_t("이 폴더에서 LUT 파일을 찾지 못했습니다.")}</p>}
            </Section>

            <Section title={_t("FFmpeg 엔진")}>
              <Row label={_t("상태")}>
                <div className="pf-inline">
                  <span className={`pf-value ${ffmpeg === false ? "bad" : ""}`}>
                    {ffmpeg === false ? _t("FFmpeg를 찾을 수 없음") : ffmpeg ? ffmpeg.replace(/^ffmpeg version\s*/i, "ffmpeg ") : _t("확인 중…")}
                  </span>
                  <button className="pf-btn" disabled={checking || !inTauri} onClick={() => void applyBins()}>
                    <RefreshCw size={13} className={checking ? "spin" : ""} /> {_t("다시 확인")}</button>
                </div>
              </Row>
              {(["ffmpeg", "ffprobe"] as const).map((tool) => {
                const b = bins?.[tool];
                if (!b) return null;
                return (
                  <Row key={tool} label={tool === "ffmpeg" ? "FFmpeg" : "FFprobe"} hint={b.path}>
                    <span className={`pf-value ${b.version ? "" : "bad"}`}>
                      {BIN_SOURCE_LABEL[b.source]} · {b.version ? b.version.replace(/^ff\w+ version\s*/i, "") : _t("실행할 수 없음")}
                    </span>
                  </Row>
                );
              })}
              <Row label={_t("FFmpeg 경로 (선택)")} hint={_t("비워 두면 앱에 내장된 기본 FFmpeg를 사용합니다")}>
                <PathField value={s.ffmpegPath} onChange={(v) => set({ ffmpegPath: v })} placeholder={_t("앱 내장 기본값 사용")} kind="file" title={_t("ffmpeg 실행 파일 선택")} />
              </Row>
              <Row label={_t("FFprobe 경로 (선택)")} hint={_t("비워 두면 앱에 내장된 기본 FFprobe를 사용합니다")}>
                <PathField value={s.ffprobePath} onChange={(v) => set({ ffprobePath: v })} placeholder={_t("앱 내장 기본값 사용")} kind="file" title={_t("ffprobe 실행 파일 선택")} />
              </Row>
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- 프로그램 ---------- */

const LICENSES: { name: string; license: string; note?: string }[] = [
  { name: "FFmpeg", license: "LGPL / GPL", note: _t("앱에 내장되어 함께 배포됩니다 · ffmpeg.org") },
  { name: "Tauri", license: "MIT / Apache-2.0" },
  { name: "React · React DOM", license: "MIT" },
  { name: "zustand · immer", license: "MIT" },
  { name: "react-resizable-panels", license: "MIT" },
  { name: _t("lucide (아이콘)"), license: "ISC" },
  { name: "fontdb · encoding_rs · base64 (Rust)", license: "MIT / Apache-2.0" },
];

function Program() {
  const status = useUpdate((u) => u.status);
  const version = useUpdate((u) => u.version);
  const auto = useSettings((s) => s.updateCheck);
  const notify = useStore((x) => x.notify);

  useEffect(() => {
    void appVersion();
  }, []);

  const open = (target: string) => backend.openTarget(target).catch((e) => notify(_t("열 수 없습니다: {0}", e), "error"));

  const factoryReset = async () => {
    const ok = await ask(_t("환경설정과 단축키를 모두 처음 상태로 되돌릴까요?\n프로젝트 파일과 홈 화면의 프로젝트 목록은 그대로 남습니다."), {
      title: _t("설정 초기화"),
      kind: "warning",
    });
    if (!ok) return;
    resetSettings();
    resetBindings();
    localStorage.removeItem("ez-proxy-mode");
    useStore.setState({ proxyMode: true });
    notify(_t("설정을 초기화했습니다"));
  };

  return (
    <>
      <Section title={_t("버전 및 업데이트")}>
        <Row label={_t("현재 버전")}>
          <span className="pf-value">EZ EDIT {version || "…"}</span>
        </Row>
        <Row label={_t("시작할 때 업데이트 확인")} hint={_t("GitHub 릴리즈의 최신 태그와 현재 버전을 비교합니다 (6시간에 한 번)")}>
          <Switch on={auto} onChange={(v) => patchSettings({ updateCheck: v })} label={auto ? _t("켜짐") : _t("꺼짐")} />
        </Row>
        <Row label={_t("수동 확인")}>
          <div className="pf-inline">
            <button className="pf-btn" disabled={status.state === "checking" || !inTauri} onClick={() => void checkForUpdate(true)}>
              <RefreshCw size={13} className={status.state === "checking" ? "spin" : ""} /> {_t("업데이트 확인")}</button>
            <button className="pf-btn" onClick={() => void open(RELEASES_URL)} disabled={!inTauri}>
              <ExternalLink size={13} /> {_t("릴리즈 페이지")}</button>
          </div>
        </Row>
        {status.state !== "idle" && (
          <div className={`pf-update ${status.state}`}>
            {status.state === "checking" && _t("확인하는 중…")}
            {status.state === "latest" && _t("최신 버전을 사용 중입니다.")}
            {status.state === "none" && _t("게시된 릴리즈가 아직 없습니다.")}
            {status.state === "error" && status.message}
            {status.state === "available" && (
              <>
                <strong>{_t("새 버전 {0}을(를) 받을 수 있습니다", status.version)}</strong> <small>{_t("(태그 {0})", status.tag)}</small>
                {status.notes && <pre>{status.notes}</pre>}
                <button className="pf-btn primary" onClick={() => void open(status.url)}>
                  <ExternalLink size={13} /> {_t("다운로드 페이지 열기")}</button>
              </>
            )}
          </div>
        )}
      </Section>

      <Section title={_t("문제 해결")}>
        <Row label={_t("오류 로그")} hint={_t("예기치 않은 오류가 기록되는 폴더")}>
          <button className="pf-btn" disabled={!inTauri} onClick={() => void backend.logDir().then(open).catch((e) => notify(_t("열 수 없습니다: {0}", e), "error"))}>
            <FolderOpen size={13} /> {_t("로그 폴더 열기")}</button>
        </Row>
        <Row label={_t("설정 전체 초기화")} hint={_t("환경설정과 단축키를 처음 상태로 (프로젝트는 유지)")}>
          <button className="pf-btn danger" onClick={() => void factoryReset()}>
            <Trash2 size={13} /> {_t("초기화")}</button>
        </Row>
      </Section>

      <Section title={_t("정보")}>
        <p className="pf-hint">{_t("EZ EDIT — PC에서 모든 작업이 이루어지는 로컬 동영상 편집기")}</p>
        <p className="pf-hint">
          {_t("개발: sacomo1357 ·")}{" "}
          <button className="link" onClick={() => void open(REPO_URL)}>
            {REPO_URL.replace("https://", "")}
          </button>
        </p>
        <h5>{_t("오픈소스 라이선스")}</h5>
        <ul className="pf-list plain">
          {LICENSES.map((l) => (
            <li key={l.name}>
              <span>
                {l.name}
                {l.note && <small className="block">{l.note}</small>}
              </span>
              <small>{l.license}</small>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
