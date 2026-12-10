import { Component, useEffect, useRef } from "react";
import type { ComponentType, ReactNode } from "react";
import { X } from "lucide-react";
import { icons, Puzzle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { guard, usePlugins } from "../lib/plugins/registry";
import type { DialogItem, ViewSpec } from "../lib/plugins/registry";
import { _t } from "../lib/i18n";

/** A plugin-supplied icon: a lucide name ("Sparkles"), an inline `<svg …>` string, or a short text / emoji. */
export function PluginIcon({ icon, size = 17 }: { icon?: string; size?: number }) {
  const t = icon?.trim();
  if (!t) return <Puzzle size={size} strokeWidth={1.7} />;
  if (t.startsWith("<svg")) return <span className="plugin-svg" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: t }} />;
  const Lucide = (icons as Record<string, LucideIcon>)[t];
  if (Lucide) return <Lucide size={size} strokeWidth={1.7} />;
  return (
    <span className="plugin-glyph" style={{ fontSize: size - 3 }}>
      {Array.from(t).slice(0, 2).join("")}
    </span>
  );
}

/** A throwing plugin component shows an error box instead of taking the app down. */
class Boundary extends Component<{ pluginId: string; children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { err: e instanceof Error ? e.message : String(e) };
  }
  componentDidCatch(e: unknown) {
    guard(this.props.pluginId, "render", () => {
      throw e;
    });
  }
  render() {
    return this.state.err ? <div className="pl-err">{_t("플러그인 오류: {0}", this.state.err)}</div> : this.props.children;
  }
}

type Instance = { update?: (ctx: any) => void; destroy?: () => void };

function DomView({ pluginId, render, ctx }: { pluginId: string; render: NonNullable<ViewSpec["render"]>; ctx: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<Instance>({});
  const renderedWith = useRef<ViewSpec["render"] | null>(null);

  const destroy = () => {
    const cur = inst.current;
    inst.current = {};
    renderedWith.current = null;
    if (cur.destroy) guard(pluginId, "cleanup", cur.destroy);
  };

  // first render, and every ctx change: a plugin that returned { update } gets it called, otherwise the view is redrawn
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cur = inst.current;
    if (cur.update && renderedWith.current === render) {
      guard(pluginId, "update", () => cur.update!(ctx));
      return;
    }
    destroy();
    el.textContent = "";
    renderedWith.current = render;
    const r = guard(pluginId, "render", () => render(el, ctx));
    inst.current = typeof r === "function" ? { destroy: r } : r && typeof r === "object" ? (r as Instance) : {};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [render, ctx, pluginId]);

  useEffect(
    () => () => {
      destroy();
      if (ref.current) ref.current.textContent = "";
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return <div ref={ref} className="plugin-dom" />;
}

/** Renders what a plugin contributed: its React `component`, or its DOM `render(el, ctx)` function. */
export function PluginView({ pluginId, spec, ctx }: { pluginId: string; spec: ViewSpec; ctx?: unknown }) {
  const Comp = spec.component as ComponentType<any> | undefined;
  return (
    <Boundary pluginId={pluginId}>
      {Comp ? <Comp {...((ctx as object) ?? {})} /> : spec.render ? <DomView pluginId={pluginId} render={spec.render} ctx={ctx} /> : null}
    </Boundary>
  );
}

const closeDialog = (d: DialogItem) => usePlugins.setState((s) => ({ dialogs: s.dialogs.filter((x) => x !== d) }));

/** Dialogs opened with api.ui.openDialog. */
export default function PluginDialogs() {
  const dialogs = usePlugins((s) => s.dialogs);
  if (!dialogs.length) return null;
  return (
    <>
      {dialogs.map((d) => (
        <div key={`${d.pluginId}:${d.id}`} className="modal-backdrop" onPointerDown={() => closeDialog(d)}>
          <div className="modal plugin-dialog" style={{ width: d.width ?? 480 }} onPointerDown={(e) => e.stopPropagation()}>
            <header className="modal-head">
              <h3>{d.title}</h3>
              <button className="ibtn" onClick={() => closeDialog(d)} aria-label={_t("닫기")}>
                <X size={16} />
              </button>
            </header>
            <div className="plugin-dialog-body">
              <PluginView pluginId={d.pluginId} spec={d} ctx={d.ctx} />
            </div>
          </div>
        </div>
      ))}
    </>
  );
}
