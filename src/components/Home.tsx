import { useEffect, useMemo, useRef, useState } from "react";
import { settings } from "../lib/settings";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft, Film, Folder, FolderInput, FolderMinus, FolderOpen, FolderPlus, LayoutGrid, List,
  MoreHorizontal, Pencil, Plus, Search, Trash2, X,
} from "lucide-react";
import { useStore } from "../store";
import { backend, fileUrl, inTauri } from "../lib/backend";
import { createFromHome, openFromHome, openProject } from "../lib/actions";
import {
  createFolder, deleteFolder, forgetProject, formatLength, moveToFolder, relativeTime, renameFolder,
  useLibrary, type LibProject,
} from "../lib/library";
import { _t } from "../lib/i18n";

type ViewMode = "grid" | "list";
type SortKey = "recent" | "name";

interface Menu {
  x: number;
  y: number;
  project?: LibProject;
  folderId?: string;
}

interface CardDrag {
  path: string;
  name: string;
  x: number;
  y: number;
  /** folder under the pointer ("" = "전체") */
  over: string | null;
}

/** Start screen: create / open projects and sort them into library folders (보관함). */
export default function Home() {
  const projects = useLibrary((s) => s.projects);
  const folders = useLibrary((s) => s.folders);
  const currentName = useStore((s) => s.project.name);
  const currentPath = useStore((s) => s.projectPath);
  const dirty = useStore((s) => s.dirty);
  const resumable = useStore((s) => !!s.projectPath || s.project.clips.length > 0 || s.project.media.length > 0);

  const [sel, setSel] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [mode, setMode] = useState<ViewMode>(() => (localStorage.getItem("ez-home-view") === "list" ? "list" : "grid"));
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [drag, setDrag] = useState<CardDrag | null>(null);

  useEffect(() => localStorage.setItem("ez-home-view", mode), [mode]);

  // a folder that was deleted can't stay selected
  useEffect(() => {
    if (sel !== "all" && !folders.some((f) => f.id === sel)) setSel("all");
  }, [folders, sel]);

  // flag project files that were moved or deleted
  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    Promise.all(projects.map((p) => backend.pathExists(p.path).catch(() => true).then((ok) => [p.path, ok] as const))).then(
      (res) => alive && setMissing(new Set(res.filter(([, ok]) => !ok).map(([p]) => p))),
    );
    return () => {
      alive = false;
    };
  }, [projects]);

  // close the context menu on any outside press
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(".home-menu")) setMenu(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [menu]);

  const folderName = sel === "all" ? _t("전체") : (folders.find((f) => f.id === sel)?.name ?? _t("전체"));
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = projects.filter((p) => (sel === "all" || p.folder === sel) && (!q || p.name.toLowerCase().includes(q)));
    return sort === "name"
      ? [...list].sort((a, b) => a.name.localeCompare(b.name, "ko"))
      : [...list].sort((a, b) => b.touchedAt - a.touchedAt);
  }, [projects, sel, query, sort]);

  const countIn = (id: string) => projects.filter((p) => p.folder === id).length;
  const folderTarget = sel === "all" ? null : sel;

  const openCard = async (p: LibProject) => {
    if (missing.has(p.path)) {
      const remove = await ask(_t("'{0}' 파일을 찾을 수 없습니다.\n{1}\n\n목록에서 제거할까요?", p.name, p.path), {
        title: "EZ EDIT",
        kind: "warning",
      });
      if (remove) forgetProject(p.path);
      return;
    }
    await openFromHome(p.path);
  };

  /* ---------- card dragging onto folders (pointer based: the webview's own drag & drop belongs to OS files) ---------- */
  const startCardDrag = (e: React.PointerEvent, p: LibProject) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let active = false;
    const overAt = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-folder-drop]");
      return el ? (el.dataset.folderDrop ?? null) : null;
    };
    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      active = true;
      setDrag({ path: p.path, name: p.name, x: ev.clientX, y: ev.clientY, over: overAt(ev.clientX, ev.clientY) });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!active) return;
      const target = overAt(ev.clientX, ev.clientY);
      if (target !== null) moveToFolder(p.path, target || undefined);
      setDrag(null);
      // swallow the click that follows the drag
      const swallow = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const cardProps = (p: LibProject) => ({
    onClick: () => void openCard(p),
    onPointerDown: (e: React.PointerEvent) => startCardDrag(e, p),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, project: p });
    },
  });

  const moreBtn = (p: LibProject) => (
    <button
      className="hp-more"
      aria-label={_t("더 보기")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setMenu({ x: r.right - 4, y: r.bottom + 4, project: p });
      }}
    >
      <MoreHorizontal size={15} />
    </button>
  );

  const isCurrent = (p: LibProject) => !!currentPath && currentPath.toLowerCase() === p.path.toLowerCase();

  return (
    <div className={`home ${drag ? "dragging" : ""}`}>
      {/* ---------- sidebar ---------- */}
      <aside className="home-side">
        <button className="home-new" onClick={() => void createFromHome(settings().newAspect, folderTarget)}>
          <Plus size={16} strokeWidth={2.4} />{_t("새로 만들기")}</button>
        <button className="home-link" onClick={() => void openProject()}>
          <FolderOpen size={15} />{_t("프로젝트 열기")}</button>
        {resumable && (
          <button className="home-link resume" onClick={() => useStore.setState({ view: "editor" })} title={_t("편집 중인 프로젝트로 돌아갑니다")}>
            <ArrowLeft size={15} />
            <span className="ellipsis">
              {currentName}
              {dirty ? " •" : ""}
            </span>
          </button>
        )}

        <div className="home-sec">
          <span>{_t("보관함")}</span>
          <button className="icon-btn" aria-label={_t("보관함 만들기")} data-tip={_t("보관함 만들기")} onClick={() => setCreating(true)}>
            <FolderPlus size={15} />
          </button>
        </div>

        <nav className="home-nav">
          <button
            className={`hn-item ${sel === "all" ? "active" : ""} ${drag?.over === "" ? "drop" : ""}`}
            data-folder-drop=""
            onClick={() => setSel("all")}
          >
            <LayoutGrid size={15} />
            <span className="ellipsis">{_t("전체")}</span>
            <span className="hn-count">{projects.length}</span>
          </button>
          <div className="hn-children">
            {folders.map((f) =>
              renaming === f.id ? (
                <NameInput
                  key={f.id}
                  initial={f.name}
                  onDone={(name) => {
                    if (name !== null) renameFolder(f.id, name);
                    setRenaming(null);
                  }}
                />
              ) : (
                <button
                  key={f.id}
                  className={`hn-item child ${sel === f.id ? "active" : ""} ${drag?.over === f.id ? "drop" : ""}`}
                  data-folder-drop={f.id}
                  onClick={() => setSel(f.id)}
                  onDoubleClick={() => setRenaming(f.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, folderId: f.id });
                  }}
                >
                  <Folder size={15} />
                  <span className="ellipsis">{f.name}</span>
                  <span className="hn-count">{countIn(f.id)}</span>
                </button>
              ),
            )}
            {creating && (
              <NameInput
                initial={_t("새 보관함")}
                onDone={(name) => {
                  setCreating(false);
                  if (name !== null) setSel(createFolder(name).id);
                }}
              />
            )}
            {!folders.length && !creating && (
              <button className="hn-empty" onClick={() => setCreating(true)}>
                {_t("+ 보관함을 만들어 프로젝트를 정리하세요")}</button>
            )}
          </div>
        </nav>
      </aside>

      {/* ---------- main ---------- */}
      <main className="home-main">
        <div className="home-head">
          <h2>
            {folderName}
            <span className="muted">{shown.length}</span>
          </h2>
          <div className="home-tools">
            <label className="home-search">
              <Search size={14} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={_t("프로젝트 검색")} />
              {query && (
                <button className="icon-btn" aria-label={_t("지우기")} onClick={() => setQuery("")}>
                  <X size={13} />
                </button>
              )}
            </label>
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              <option value="recent">{_t("최근 항목")}</option>
              <option value="name">{_t("이름")}</option>
            </select>
            <div className="seg">
              <button className={mode === "grid" ? "active" : ""} onClick={() => setMode("grid")} aria-label={_t("격자 보기")}>
                <LayoutGrid size={14} />
              </button>
              <button className={mode === "list" ? "active" : ""} onClick={() => setMode("list")} aria-label={_t("목록 보기")}>
                <List size={14} />
              </button>
            </div>
          </div>
        </div>

        {!shown.length ? (
          <div className="home-empty">
            <Film size={34} strokeWidth={1.4} />
            {query
              ? _t("검색 결과가 없습니다")
              : sel === "all"
                ? _t("아직 저장한 프로젝트가 없습니다. 새로 만들거나 .ezproj 파일을 열어 보세요.")
                : _t("이 보관함은 비어 있습니다. 프로젝트 카드를 여기로 끌어다 놓거나 우클릭 메뉴에서 이동하세요.")}
          </div>
        ) : mode === "grid" ? (
          <div className="hp-grid">
            {shown.map((p) => (
              <div key={p.path} className={`hp-card ${missing.has(p.path) ? "missing" : ""} ${isCurrent(p) ? "current" : ""}`} {...cardProps(p)}>
                <div className="hp-thumb">
                  {p.thumb ? (
                    <img src={fileUrl(p.thumb)} alt="" draggable={false} onError={(e) => (e.currentTarget.style.display = "none")} />
                  ) : (
                    <Film size={26} strokeWidth={1.3} className="hp-ph" />
                  )}
                  <span className="hp-dur">{formatLength(p.duration)}</span>
                  {missing.has(p.path) && <span className="hp-flag">{_t("파일 없음")}</span>}
                  {isCurrent(p) && <span className="hp-flag cur">{_t("편집 중")}</span>}
                  {moreBtn(p)}
                </div>
                <div className="hp-name ellipsis" title={p.path}>
                  {p.name}
                </div>
                <div className="hp-meta">
                  {relativeTime(p.touchedAt)} · {p.aspect}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="hp-table">
            <div className="hp-row head">
              <span>{_t("이름")}</span>
              <span>{_t("최근 항목")}</span>
              <span>{_t("길이")}</span>
              <span>{_t("비율")}</span>
              <span>{_t("보관함")}</span>
              <span />
            </div>
            {shown.map((p) => (
              <div key={p.path} className={`hp-row ${missing.has(p.path) ? "missing" : ""}`} {...cardProps(p)}>
                <span className="hp-rname ellipsis" title={p.path}>
                  <span className="hp-mini">{p.thumb && <img src={fileUrl(p.thumb)} alt="" draggable={false} />}</span>
                  {p.name}
                  {missing.has(p.path) && <em className="danger"> {_t("· 파일 없음")}</em>}
                  {isCurrent(p) && <em className="ok"> {_t("· 편집 중")}</em>}
                </span>
                <span className="muted">{relativeTime(p.touchedAt)}</span>
                <span className="muted">{formatLength(p.duration)}</span>
                <span className="muted">{p.aspect}</span>
                <span className="muted ellipsis">{folders.find((f) => f.id === p.folder)?.name ?? "—"}</span>
                {moreBtn(p)}
              </div>
            ))}
          </div>
        )}
      </main>

      {/* ---------- context menu ---------- */}
      {menu && (
        <div className="home-menu dropdown" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 260) }}>
          {menu.project && (
            <>
              <button
                onClick={() => {
                  const p = menu.project!;
                  setMenu(null);
                  void openCard(p);
                }}
              >
                <FolderOpen size={15} />
                <span className="label">{_t("열기")}</span>
              </button>
              <div className="divider" />
              <div className="menu-cap">{_t("보관함으로 이동")}</div>
              {folders.map((f) => (
                <button
                  key={f.id}
                  className={menu.project!.folder === f.id ? "current" : ""}
                  onClick={() => {
                    moveToFolder(menu.project!.path, f.id);
                    setMenu(null);
                  }}
                >
                  <FolderInput size={15} />
                  <span className="label ellipsis">{f.name}</span>
                </button>
              ))}
              <button
                onClick={() => {
                  setMenu(null);
                  setCreating(true);
                }}
              >
                <FolderPlus size={15} />
                <span className="label">{_t("새 보관함…")}</span>
              </button>
              {menu.project.folder && (
                <button
                  onClick={() => {
                    moveToFolder(menu.project!.path, undefined);
                    setMenu(null);
                  }}
                >
                  <FolderMinus size={15} />
                  <span className="label">{_t("보관함에서 빼기")}</span>
                </button>
              )}
              <div className="divider" />
              <button
                onClick={() => {
                  forgetProject(menu.project!.path);
                  setMenu(null);
                }}
              >
                <Trash2 size={15} />
                <span className="label">{_t("목록에서 제거")}</span>
                <span className="kbd">{_t("파일은 유지")}</span>
              </button>
            </>
          )}
          {menu.folderId && (
            <>
              <button
                onClick={() => {
                  setRenaming(menu.folderId!);
                  setMenu(null);
                }}
              >
                <Pencil size={15} />
                <span className="label">{_t("이름 바꾸기")}</span>
              </button>
              <button
                onClick={() => {
                  deleteFolder(menu.folderId!);
                  setMenu(null);
                }}
              >
                <Trash2 size={15} />
                <span className="label">{_t("보관함 삭제")}</span>
                <span className="kbd">{_t("프로젝트는 유지")}</span>
              </button>
            </>
          )}
        </div>
      )}

      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {drag.name}
        </div>
      )}
    </div>
  );
}

/** Inline folder-name editor: Enter / blur commits, Esc cancels (null). */
function NameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v && v.trim() ? v : null);
  };
  return (
    <div className="hn-item child editing">
      <Folder size={15} />
      <input
        ref={ref}
        defaultValue={initial}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(e.currentTarget.value);
          if (e.key === "Escape") finish(null);
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
      />
    </div>
  );
}
