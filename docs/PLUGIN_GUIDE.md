# EZ EDIT 플러그인 개발 가이드 (API 버전 1)

플러그인으로 **화면(UI)** 을 바꾸거나 **편집 엔진**(영상 효과, 미리보기 그리기, 내보내기 명령)을 확장할 수 있습니다.
플러그인은 폴더 하나이고, 코드는 `index.js` 파일 하나면 충분합니다. 빌드 도구가 필요 없습니다.

> 이 문서는 사람과 **AI 코딩 도우미(바이브 코딩)** 둘 다를 위해 쓰였습니다.
> AI에게 시킬 때는 이 파일과 `ezedit-plugin.d.ts` 를 함께 보여 주고 만들고 싶은 것을 말하면 됩니다. (맨 아래 "AI에게 시키는 법" 참고)

---

## 1. 5분 시작

1. EZ EDIT → 환경설정 → **플러그인** → **새 플러그인 만들기** 에 이름을 적고 만듭니다.
   플러그인 폴더에 `plugin.json` + `index.js` 예제가 만들어지고, 이 가이드와 타입 파일도 같이 놓입니다.
2. **개발자 모드** 를 켭니다. `index.js` 를 저장할 때마다 자동으로 다시 불러옵니다.
3. 플러그인 목록에서 방금 만든 플러그인을 **켭니다** (처음 켤 때 한 번 경고가 나옵니다).
4. `index.js` 를 고치고 저장 → 바로 화면에 반영됩니다. 오류는 알림과 로그 파일(`환경설정 → 프로그램`)에 남습니다.

## 2. 폴더 구조

```
plugins/
  ezedit-plugin.d.ts      ← 타입 (자동완성용)
  PLUGIN_GUIDE.md         ← 이 문서
  my-plugin/
    plugin.json           ← 이름·버전 등 정보
    index.js              ← 코드 (ES 모듈, export default)
```

플러그인 폴더 위치는 환경설정 → 플러그인에서 바꿀 수 있습니다. 기본값은 앱 데이터 폴더 아래 `plugins` 입니다.

### plugin.json

```json
{
  "id": "my-plugin",
  "name": "내 플러그인",
  "version": "0.1.0",
  "apiVersion": 1,
  "author": "나",
  "description": "한 줄 설명",
  "main": "index.js"
}
```

- `id`: 영문·숫자·`-`·`_`·`.` 만. 효과·명령 id 앞에 자동으로 붙습니다.
- `apiVersion`: 지금은 `1`. 앱보다 큰 값이면 불러오지 않고 오류로 표시합니다.
- `main`: 생략하면 `index.js`. 폴더 밖(`..`, 절대 경로)은 쓸 수 없습니다.

### index.js

```js
// @ts-check
/// <reference path="../ezedit-plugin.d.ts" />

/** @type {import("../ezedit-plugin").EzEditPlugin} */
export default {
  activate(api) {
    api.ui.notify("안녕하세요!");
  },
  deactivate() {},
};
```

- 단일 파일 ES 모듈입니다. **다른 파일을 `import` 할 수 없습니다** (파일이 Blob 으로 읽히기 때문). 여러 파일이 필요하면 `api.fs.readPluginFile("data.json")` 로 읽거나 한 파일에 합치세요.
- npm 패키지도 못 씁니다. 필요하면 CDN 주소를 동적 `import("https://…")` 하거나 코드를 직접 붙여 넣으세요.
- React 는 `api.React` / `api.h`(= createElement) 를 쓰세요. JSX 는 지원하지 않습니다.
- `activate` 안에서 등록한 것은 **플러그인을 끄거나 다시 불러올 때 전부 자동 정리**됩니다. `deactivate` 는 타이머·소켓 같은 외부 자원만 정리하면 됩니다.

---

## 3. UI 확장 (`api.ui`)

| 메서드 | 하는 일 |
|---|---|
| `addToolbarButton({ id, title, icon, onClick, active?, disabled? })` | 타임라인 툴바에 버튼 추가 |
| `addPanel({ id, title, icon, render \| component })` | 왼쪽 리소스 패널에 새 탭 |
| `addInspectorSection({ id, title, when?, render \| component })` | 클립 인스펙터의 **플러그인** 탭에 구역 (ctx = `{ clip, project }`) |
| `addMenuItem({ id, label, shortcut?, onClick })` | 앱 메뉴(☰)에 항목 |
| `addClipMenuItem({ id, label, when?, onClick(clip) })` | 클립 우클릭 메뉴에 항목 |
| `openDialog({ title, width?, ctx?, render \| component })` | 대화상자 열기, `{ close }` 반환 |
| `addStyle(css)` | 앱 전체 CSS 추가 (원하는 곳 어디든 모양 변경) |
| `setCssVars({ "--accent": "#ff6b6b" })` | 색상 변수 바꾸기 |
| `notify(text, "info" \| "error")` | 알림 띄우기 |
| `confirm(message)` / `pickFile` / `pickFolder` / `saveFile` | 시스템 대화상자 |

모든 `add…` 는 **제거 함수**를 돌려줍니다 (직접 부를 필요는 거의 없습니다).

아이콘(`icon`)은 세 가지 중 아무거나: lucide 이름(`"Sparkles"`, `"Wand2"`), `"<svg …>"` 문자열, 이모지/글자(`"🎬"`).

### render(el, ctx) 와 component

```js
// 1) DOM 으로 그리기
api.ui.addPanel({
  id: "p", title: "내 패널", icon: "Smile",
  render(el) {
    el.innerHTML = "<button>누르기</button>";
    el.querySelector("button").onclick = () => api.ui.notify("눌렀어요");
    return () => (el.innerHTML = ""); // 정리 함수(선택)
  },
});

// 2) React 로 그리기 (JSX 없이 api.h)
const { useState } = api.React;
function Counter() {
  const [n, setN] = useState(0);
  return api.h("button", { onClick: () => setN(n + 1) }, "클릭 " + n);
}
api.ui.openDialog({ title: "카운터", component: Counter });
```

- 인스펙터 구역은 선택한 클립이 바뀔 때마다 `render` 가 다시 불립니다. 같은 요소를 유지하며 갱신하려면 `{ update(ctx) { … } }` 를 돌려주세요.
- React `component` 는 props 로 ctx 를 받습니다 (인스펙터: `{ clip, project }`).
- 플러그인 화면에서 던진 오류는 해당 영역만 오류 상자로 바뀌고 앱은 계속 동작합니다.

### 앱 모양을 바꾸기

```js
api.ui.addStyle(`
  .timeline { --track-h: 56px; }
  .tb-icon { border-radius: 999px; }
`);
api.ui.setCssVars({ "--accent": "#ff6b6b", "--accent-rgb": "255, 107, 107" });
```

클래스 이름은 개발자 도구(F12)로 확인하세요. 앱 업데이트로 클래스가 바뀔 수 있으니 CSS 변수를 우선 쓰는 편이 안전합니다.

---

## 4. 명령과 단축키 (`api.commands`)

```js
api.commands.register({
  id: "cut-here", label: "여기서 자르기",
  keys: ["Ctrl+Shift+KeyX"],
  run: () => api.editor.getState().splitAtPlayhead(),
});
```

- 등록한 명령은 환경설정 → 단축키 → **플러그인** 그룹에 나타나, 사용자가 키를 바꾸거나 지울 수 있습니다.
- 키 이름은 `KeyA`, `Digit1`, `F5`, `Space` 같은 `KeyboardEvent.code` 형식에 `Ctrl+` `Shift+` `Alt+` 를 붙입니다.

---

## 5. 편집기 읽기·쓰기 (`api.editor`)

```js
const s = api.editor.getState();
s.project.clips;            // 모든 클립
s.playhead;                 // 재생 헤드(초)
s.selectedIds;              // 선택된 클립 id
s.setPlayhead(10);          // 재생 헤드 이동
s.addText();                // 텍스트 클립 추가
s.splitAtPlayhead();        // 분할

// 프로젝트를 직접 수정 (Ctrl+Z 로 되돌릴 수 있음)
api.editor.edit((p) => {
  const c = p.clips.find((x) => x.id === s.selectedClipId);
  if (c) c.transform.scale = 1.5;
});

api.editor.subscribe((state, prev) => { /* 상태가 바뀔 때마다 */ });
```

- `getState()` 는 **현재 스냅샷**입니다. 오래 들고 있지 말고 필요할 때마다 다시 부르세요.
- 전체 동작 목록은 `Object.keys(api.editor.getState())` 로 볼 수 있습니다. 대표적인 것은 `ezedit-plugin.d.ts` 의 `EditorState` 에 있습니다.
- 프로젝트 데이터는 직접 바꾸지 말고 `api.editor.edit(...)` 나 `updateClip`, `updateTransform` 같은 동작을 쓰세요 (되돌리기·자동 저장이 맞물립니다).

---

## 6. 엔진 확장 (`api.engine`)

### 6-1. 비디오 효과

클립 인스펙터 → **플러그인** → "효과 추가" 에서 사용자가 고르는 클립별 효과입니다.
`params` 만 선언하면 슬라이더·체크박스·색상 선택 같은 **컨트롤이 자동으로** 생기고, 값은 프로젝트에 저장됩니다.

```js
api.engine.addVideoEffect({
  id: "mono",
  name: "흑백 (농도 조절)",
  params: [
    { key: "amount", label: "농도", type: "number", min: 0, max: 100, default: 100, unit: "%" },
    { key: "tint", label: "색조", type: "color", default: "#ffffff" },
  ],

  // 미리보기: ctx 는 이 클립의 그림이 이미 그려진 캔버스입니다.
  canvas(ctx, frame, p) {
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.filter = `grayscale(${p.amount}%)`;
    ctx.drawImage(ctx.canvas, 0, 0);
    ctx.restore();
  },

  // 내보내기: ffmpeg 필터 문자열. 비율이 다르면 근사해도 됩니다.
  ffmpeg(p) {
    return `hue=s=${(1 - p.amount / 100).toFixed(3)}`;
  },
});
```

**파라미터 종류** (`ParamDef.type`)

| type | 컨트롤 | 값 | 사용하는 속성 |
|---|---|---|---|
| `"number"` (기본) | 슬라이더 + 숫자 입력 | number | `min` `max` `step` `unit` `default` |
| `"boolean"` | 체크박스 | boolean | `default` |
| `"select"` | 드롭다운 | string / number | `options` (값 또는 `{ value, label }`) |
| `"color"` | 색상 선택 | `"#rrggbb"` | `default` |
| `"text"` | 글자 입력 | string | `default` |

**canvas(ctx, frame, params) 규칙**

- `ctx.canvas` 는 클립 그림 크기(`frame.width × frame.height`)의 임시 캔버스이고, 클립 그림이 이미 들어 있습니다. 그 결과가 변형(위치·크기·회전·불투명도)과 마스크·블렌딩 앞에서 쓰입니다.
- 그림을 바꾸는 방법: `ctx.filter` + 자기 자신 그리기(위 예제), `getImageData` → 픽셀 수정 → `putImageData`, 새 도형 덧그리기 등.
- 시간에 따라 변하는 효과는 `frame.time`(클립 기준 초) 또는 `frame.timelineTime` 을 쓰세요.
- **매 프레임 호출됩니다.** 무거운 계산은 피하고, 가능하면 `ctx.filter` 같은 내장 기능을 쓰세요.

**ffmpeg(params, info) 규칙**

- 필터 문자열 하나, 또는 문자열 배열을 돌려줍니다. 돌려주지 않으면(없으면) 그 효과는 **내보내기에 반영되지 않고** 내보내기 때 "미리보기 전용 효과" 경고가 뜹니다.
- 미리보기(canvas)와 내보내기(ffmpeg)의 결과가 완전히 같을 수는 없습니다. 비슷하게 맞추세요.
- 필터에 쓰는 글자는 직접 이스케이프하세요 (`:` `,` `'` 등).

### 6-2. 미리보기 그리기 훅 (미리보기 전용)

```js
api.engine.onAfterDraw((ctx, { width, height, time }) => {
  ctx.fillStyle = "rgba(255,255,255,.6)";
  ctx.font = "24px sans-serif";
  ctx.fillText("T " + time.toFixed(2), 20, 40);
});
```

`onBeforeDraw`(배경 직후) / `onAfterDraw`(모든 클립 뒤) 가 있고, 안내선·워터마크 미리보기 같은 용도입니다. **내보내기에는 쓰이지 않습니다.**

### 6-3. 내보내기 명령 바꾸기 (고급)

```js
api.events.on("export:args", (args, settings) => {
  // args: ffmpeg 에 넘길 인자 배열. 새 배열을 돌려주면 그걸로 실행됩니다.
  return [...args.slice(0, -1), "-metadata", "comment=made with plugin", args[args.length - 1]];
});
```

마지막 인자(출력 파일 경로)의 위치는 보통 마지막입니다. 잘못 바꾸면 내보내기가 실패하니 반드시 시험하세요.

---

## 7. 이벤트 (`api.events`)

| 이름 | 인자 | 시점 |
|---|---|---|
| `app:ready` | – | 플러그인들이 (다시) 불러와진 뒤 |
| `project:changed` | project | 프로젝트가 바뀔 때마다 (자주 불립니다) |
| `playhead:changed` | seconds | 재생 헤드 이동 (재생 중엔 매 프레임) |
| `selection:changed` | clips | 선택 변경 |
| `export:args` | args, settings | 내보내기 직전, 새 배열을 돌려주면 대체 |
| `export:done` | path | 내보내기 완료 |

핸들러는 가볍게 쓰세요. `project:changed` / `playhead:changed` 안에서 프로젝트를 수정하면 무한 반복이 될 수 있습니다.

---

## 8. 저장·파일·로그

```js
api.storage.set("count", 3);          // 플러그인 전용 저장소 (JSON)
api.storage.get("count", 0);

await api.fs.readText("C:/data/a.txt");
await api.fs.writeText("C:/data/b.txt", "내용");
await api.fs.readPluginFile("preset.json"); // 내 플러그인 폴더 안 파일

api.log("디버그 값", 123);            // 콘솔 + 로그 파일
```

---

## 9. 레시피 모음 (그대로 복사해 쓰세요)

**A. 선택한 클립을 1.2배 확대하는 버튼**

```js
api.ui.addToolbarButton({
  id: "zoom12", title: "1.2배 확대", icon: "ZoomIn",
  onClick() {
    const ids = api.editor.getState().selectedIds;
    api.editor.edit((p) => p.clips.filter((c) => ids.includes(c.id)).forEach((c) => (c.transform.scale *= 1.2)));
  },
});
```

**B. 비네트(가장자리 어둡게) 효과**

```js
api.engine.addVideoEffect({
  id: "vignette", name: "비네트 (예제)",
  params: [{ key: "strength", label: "세기", min: 0, max: 100, default: 50, unit: "%" }],
  canvas(ctx, f, p) {
    const { width: w, height: h } = f;
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, `rgba(0,0,0,${p.strength / 100})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  },
  ffmpeg: (p) => `vignette=angle=${(0.2 + (p.strength / 100) * 0.8).toFixed(3)}`,
});
```

**C. 클립 우클릭 → "이름에 길이 붙이기"**

```js
api.ui.addClipMenuItem({
  id: "name-len", label: "이름에 길이 붙이기",
  onClick(clip) {
    api.editor.edit((p) => {
      const c = p.clips.find((x) => x.id === clip.id);
      if (c) c.name = (c.name ?? "클립") + " (" + c.duration.toFixed(1) + "s)";
    });
  },
});
```

**D. 재생 헤드에 마커 + 메모 대화상자**

```js
api.commands.register({
  id: "quick-marker", label: "빠른 마커", keys: ["Ctrl+Shift+KeyM"],
  run: () => api.editor.getState().addMarker(),
});
```

**E. 앱 색상 테마**

```js
api.ui.setCssVars({ "--accent": "#9ad0ff", "--accent-strong": "#6fb3f0", "--accent-rgb": "154, 208, 255" });
```

---

## 10. 안전 · 주의

- **플러그인은 앱과 같은 권한으로 실행됩니다.** 파일을 읽고 쓰고, 프로젝트를 바꾸고, 네트워크에 접속할 수 있습니다. 출처를 아는 플러그인만 켜세요. 그래서 새 플러그인은 처음엔 항상 **꺼짐** 상태이고, 켤 때 경고가 나옵니다.
- 플러그인 코드의 오류는 알림으로 보이고 앱은 계속 동작합니다 (같은 오류는 몇 초에 한 번만 알립니다). 심하게 느려지면 플러그인을 끄세요.
- 프로젝트 파일에는 효과의 id(`플러그인id:효과id`)와 값이 저장됩니다. 플러그인이 없거나 꺼져 있어도 프로젝트는 열리며, 해당 효과는 "(플러그인 꺼짐)" 으로 표시되고 적용되지 않습니다. 효과 id 를 한 번 배포한 뒤에는 바꾸지 마세요.
- `api.internals` 는 앱 내부에 제한 없이 접근하는 통로입니다. 앱 업데이트 때 바뀔 수 있으니 꼭 필요할 때만 쓰세요.
- `apiVersion` 이 오르면 옛 플러그인이 동작하지 않을 수 있습니다. 플러그인에는 `"apiVersion": 1` 을 적어 두세요.

## 11. 문제 해결

| 증상 | 확인 |
|---|---|
| 목록에 안 보임 | 폴더 안에 `plugin.json` 이 있는지, 환경설정의 플러그인 폴더가 맞는지 |
| "activate 함수를 내보내야 합니다" | `export default { activate(api) { … } }` 형태인지 |
| 켰는데 화면에 아무것도 없음 | 인스펙터 구역은 클립을 선택해야 '플러그인' 탭에 나타납니다. `when` 조건도 확인 |
| 효과가 내보내기에 안 나옴 | `ffmpeg()` 가 필터 문자열을 돌려주는지, 내보내기 경고 확인 |
| 수정해도 그대로 | 개발자 모드를 켜거나 "다시 불러오기" 를 누르세요 |
| 오류 내용 | 환경설정 → 프로그램 → 로그 폴더 열기, 또는 F12 콘솔 |

---

## 12. AI에게 시키는 법 (바이브 코딩)

1. 환경설정 → 플러그인 → **새 플러그인 만들기** 로 폴더를 만들고, **개발자 모드**를 켭니다.
2. AI 도우미(Claude, ChatGPT 등)에게 `PLUGIN_GUIDE.md` 와 `ezedit-plugin.d.ts` 의 내용을 붙여 넣고 아래처럼 요청합니다.

```
첨부한 EZ EDIT 플러그인 가이드와 타입 파일을 읽고, index.js 한 파일짜리 플러그인을 만들어 줘.
- 규칙: export default { activate(api) {…} }, 다른 파일/패키지 import 금지, JSX 금지(api.h 사용), 외부 라이브러리 없이.
- 만들 것: (여기에 원하는 기능을 구체적으로. 예: "선택한 비디오 클립에 필름 그레인 효과를 추가. 세기 슬라이더 있음.
  미리보기는 canvas, 내보내기는 ffmpeg noise 필터로.")
- plugin.json 도 같이 줘.
```

3. 받은 코드를 `index.js` 에 붙여 넣고 저장하면 개발자 모드가 자동으로 다시 불러옵니다.
4. 오류가 나면 알림에 뜬 메시지를 그대로 AI에게 보여 주고 고쳐 달라고 하세요.

**AI가 자주 틀리는 부분 (프롬프트에 덧붙이면 좋음)**

- `import` 로 다른 파일/패키지를 가져오려 함 → 단일 파일, import 금지라고 명시
- JSX 사용 → `api.h("div", props, …children)` 만 가능
- 프로젝트 데이터를 직접 대입 → `api.editor.edit(draft => …)` 를 써야 되돌리기가 됨
- 효과의 `canvas` 에서 새 캔버스를 만들어 반환 → 반환값은 무시되고 `ctx` 위에 직접 그려야 함
- 효과 `ffmpeg` 를 빼먹음 → 내보내기에 반영되지 않음 (미리보기 전용이면 괜찮음)
