import { _t } from "../i18n";

/**
 * Files written by "새 플러그인 만들기": a small plugin that touches every extension point, heavily commented.
 * The comments and the visible strings go through _t, so the generated plugin is in the app's language.
 * (Keys must not contain double quotes — tools/sync scans them with a simple pattern.)
 */

export const templateManifest = (id: string, name: string) =>
  JSON.stringify(
    {
      id,
      name,
      version: "0.1.0",
      apiVersion: 1,
      author: "",
      description: _t("EZ EDIT 플러그인 예제 — 툴바 버튼, 패널, 인스펙터, 단축키, 비디오 효과를 보여 줍니다"),
      main: "index.js",
    },
    null,
    2,
  ) + "\n";

/** A string that ends up inside a JS string literal ("…") of the generated file. */
const js = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n");

/** Like js(_t(key, …)), but each extra argument is a JS expression that is concatenated into the literal. */
function jsf(key: string, ...exprs: string[]) {
  const text = js(_t(key, ...exprs.map((_, i) => `\u0000${i}\u0000`)));
  return text.replace(/\u0000(\d+)\u0000/g, (_m, i) => `" + ${exprs[Number(i)]} + "`);
}

export const templateIndex = (name: string) =>
  `// @ts-check
/// <reference path="../ezedit-plugin.d.ts" />
//
// ${name.replace(/[\r\n]+/g, " ")} — ${_t("EZ EDIT 플러그인")}
// ${_t("이 파일 하나가 플러그인 전체입니다. 저장하면 (환경설정 → 플러그인 → 개발자 모드) 자동으로 다시 불러옵니다.")}
// ${_t("AI에게 시킬 때는 같은 폴더 위쪽의 PLUGIN_GUIDE.md 와 ezedit-plugin.d.ts 를 함께 보여 주세요.")}

/** @type {import("../ezedit-plugin").EzEditPlugin} */
export default {
  activate(api) {
    const state = api.editor; // ${_t("편집기 전체 상태/동작: state.getState().playhead, .project, .addText() ...")}

    // 1) ${_t("타임라인 툴바 버튼 — 아이콘은 lucide 이름(Sparkles), <svg ...> 문자열, 이모지 중 아무거나")}
    api.ui.addToolbarButton({
      id: "hello",
      title: "${js(_t("Hello 플러그인"))}",
      icon: "Sparkles",
      onClick() {
        const t = state.getState().playhead;
        api.ui.notify("${jsf("안녕하세요! 재생 헤드는 {0}초입니다", "t.toFixed(2)")}");
      },
    });

    // 2) ${_t("왼쪽 리소스 패널에 새 탭 — render(el)로 el 안에 마음대로 그립니다 (React를 쓰려면 component 사용)")}
    api.ui.addPanel({
      id: "panel",
      title: "Hello",
      icon: "Smile",
      render(el) {
        el.innerHTML =
          '<div style="padding:12px;display:grid;gap:8px">' +
          "<b>${js(_t("Hello 패널"))}</b>" +
          '<button id="add-text">${_t("텍스트 클립 추가").replace(/'/g, "\\'")}</button>' +
          "</div>";
        el.querySelector("#add-text").onclick = () => state.getState().addText();
        return () => (el.innerHTML = ""); // ${_t("정리 함수 (선택)")}
      },
    });

    // 3) ${_t("인스펙터 — 클립을 선택하면 플러그인 탭에 나타납니다. when 으로 대상을 고릅니다")}
    api.ui.addInspectorSection({
      id: "info",
      title: "${js(_t("Hello 정보"))}",
      when: (clip) => clip.type !== "audio",
      render(el, ctx) {
        const label = (clip) => "${jsf("선택한 클립: {0}, 길이 {1}초", "clip.type", "clip.duration.toFixed(2)")}";
        el.textContent = label(ctx.clip);
        return { update: (next) => (el.textContent = label(next.clip)) };
      },
    });

    // 4) ${_t("단축키 명령 — 환경설정 → 단축키 → 플러그인에서 사용자가 키를 바꿀 수 있습니다")}
    api.commands.register({
      id: "hello",
      label: "${js(_t("Hello 알림"))}",
      keys: ["Ctrl+Shift+KeyH"],
      run: () => api.ui.notify("${js(_t("단축키로 실행했습니다"))}"),
    });

    // 5) ${_t("비디오 효과 — 클립 인스펙터 → 플러그인 → 효과 추가에서 고릅니다. params 로 컨트롤이 자동으로 생깁니다")}
    api.engine.addVideoEffect({
      id: "bc",
      name: "${js(_t("밝기·대비 (예제)"))}",
      params: [
        { key: "brightness", label: "${js(_t("밝기"))}", type: "number", min: -100, max: 100, default: 0, unit: "%" },
        { key: "contrast", label: "${js(_t("대비"))}", type: "number", min: 0, max: 200, default: 100, unit: "%" },
      ],
      // ${_t("미리보기: ctx 는 클립 그림 크기의 캔버스. 이 위에 그려진 그림을 고쳐 쓰면 됩니다")}
      canvas(ctx, frame, p) {
        ctx.save();
        ctx.globalCompositeOperation = "copy";
        ctx.filter = "brightness(" + (100 + p.brightness) + "%) contrast(" + p.contrast + "%)";
        ctx.drawImage(ctx.canvas, 0, 0);
        ctx.restore();
      },
      // ${_t("내보내기: ffmpeg 필터 문자열 (배열도 가능). 없으면 이 효과는 미리보기에만 보입니다. 두 결과는 근사치입니다")}
      ffmpeg(p) {
        return "eq=brightness=" + (p.brightness / 200).toFixed(3) + ":contrast=" + (p.contrast / 100).toFixed(3);
      },
    });

    // 6) ${_t("이벤트")} — "project:changed", "playhead:changed", "selection:changed", "export:args", "export:done", "app:ready"
    api.events.on("selection:changed", (clips) => api.log("${js(_t("선택된 클립 수:"))}", clips.length));

    // 7) ${_t("내보내기 ffmpeg 명령을 바꾸고 싶다면 (고급) — 새 배열을 돌려주면 그걸로 실행합니다")}
    // api.events.on("export:args", (args, settings) => [...args]);
  },

  deactivate() {
    // ${_t("등록한 UI·명령·효과·이벤트는 자동으로 정리됩니다. 타이머나 외부 자원만 여기서 정리하세요.")}
  },
};
`;
