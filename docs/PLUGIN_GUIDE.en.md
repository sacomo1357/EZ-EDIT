# EZ EDIT Plugin Guide (API version 1)

Plugins can change the **UI** or extend the **editing engine** (video effects, preview drawing, export commands).
A plugin is a single folder, and one `index.js` file is all the code you need. No build tools required.

> This document is written for both humans and **AI coding assistants (vibe coding)**.
> When you ask an AI for help, show it this file together with `ezedit-plugin.d.ts` and describe what you want. (See "Asking an AI" at the bottom.)

---

## 1. Five-minute start

1. In EZ EDIT go to Preferences → **Plugins** → **Create new plugin**, enter a name and create it.
   The plugin folder gets a `plugin.json` + `index.js` example, and this guide and the type file are placed next to it.
2. Turn on **Developer mode**. `index.js` is reloaded automatically every time you save it.
3. **Enable** the plugin you just created in the plugin list (a warning appears the first time you enable one).
4. Edit `index.js` and save → the change shows up right away. Errors appear as notifications and in the log file (`Preferences → Application`).

## 2. Folder structure

```
plugins/
  ezedit-plugin.d.ts      ← types (for autocomplete)
  PLUGIN_GUIDE.md         ← this document
  my-plugin/
    plugin.json           ← name, version and other info
    index.js              ← code (ES module, export default)
```

The plugins folder can be changed in Preferences → Plugins. The default is a `plugins` folder inside the app data folder.

### plugin.json

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "0.1.0",
  "apiVersion": 1,
  "author": "Me",
  "description": "One-line description",
  "main": "index.js"
}
```

- `id`: letters, digits, `-`, `_` and `.` only. It is automatically prefixed to effect and command ids.
- `apiVersion`: currently `1`. If it is higher than the app's, the plugin is not loaded and shows an error.
- `main`: defaults to `index.js`. Paths outside the folder (`..`, absolute paths) are not allowed.

### index.js

```js
// @ts-check
/// <reference path="../ezedit-plugin.d.ts" />

/** @type {import("../ezedit-plugin").EzEditPlugin} */
export default {
  activate(api) {
    api.ui.notify("Hello!");
  },
  deactivate() {},
};
```

- It is a single-file ES module. **You cannot `import` other files** (the file is loaded as a Blob). If you need several files, read them with `api.fs.readPluginFile("data.json")` or merge them into one file.
- npm packages are not available either. If you need one, use a dynamic `import("https://…")` from a CDN or paste the code in.
- For React use `api.React` / `api.h` (= createElement). JSX is not supported.
- Everything registered inside `activate` is **cleaned up automatically when the plugin is turned off or reloaded**. `deactivate` only needs to release external resources such as timers and sockets.

---

## 3. Extending the UI (`api.ui`)

| Method | What it does |
|---|---|
| `addToolbarButton({ id, title, icon, onClick, active?, disabled? })` | Adds a button to the timeline toolbar |
| `addPanel({ id, title, icon, render \| component })` | Adds a new tab to the left resource panel |
| `addInspectorSection({ id, title, when?, render \| component })` | Adds a section to the **Plugin** tab of the clip inspector (ctx = `{ clip, project }`) |
| `addMenuItem({ id, label, shortcut?, onClick })` | Adds an item to the app menu (☰) |
| `addClipMenuItem({ id, label, when?, onClick(clip) })` | Adds an item to the clip right-click menu |
| `openDialog({ title, width?, ctx?, render \| component })` | Opens a dialog and returns `{ close }` |
| `addStyle(css)` | Adds app-wide CSS (change the look of anything) |
| `setCssVars({ "--accent": "#ff6b6b" })` | Changes colour variables |
| `notify(text, "info" \| "error")` | Shows a notification |
| `confirm(message)` / `pickFile` / `pickFolder` / `saveFile` | System dialogs |

Every `add…` returns a **remove function** (you rarely need to call it yourself).

The icon (`icon`) can be any of three things: a lucide name (`"Sparkles"`, `"Wand2"`), an `"<svg …>"` string, or an emoji/character (`"🎬"`).

### render(el, ctx) and component

```js
// 1) Draw with the DOM
api.ui.addPanel({
  id: "p", title: "My panel", icon: "Smile",
  render(el) {
    el.innerHTML = "<button>Press</button>";
    el.querySelector("button").onclick = () => api.ui.notify("Pressed");
    return () => (el.innerHTML = ""); // cleanup function (optional)
  },
});

// 2) Draw with React (api.h instead of JSX)
const { useState } = api.React;
function Counter() {
  const [n, setN] = useState(0);
  return api.h("button", { onClick: () => setN(n + 1) }, "Clicks " + n);
}
api.ui.openDialog({ title: "Counter", component: Counter });
```

- An inspector section's `render` is called again whenever the selected clip changes. To keep the same elements and just update them, return `{ update(ctx) { … } }`.
- A React `component` receives ctx as props (inspector: `{ clip, project }`).
- If an error is thrown inside a plugin's UI, only that area turns into an error box and the app keeps running.

### Changing the look of the app

```js
api.ui.addStyle(`
  .timeline { --track-h: 56px; }
  .tb-icon { border-radius: 999px; }
`);
api.ui.setCssVars({ "--accent": "#ff6b6b", "--accent-rgb": "255, 107, 107" });
```

Find class names with the developer tools (F12). Class names may change in app updates, so prefer CSS variables where you can.

---

## 4. Commands and shortcuts (`api.commands`)

```js
api.commands.register({
  id: "cut-here", label: "Cut here",
  keys: ["Ctrl+Shift+KeyX"],
  run: () => api.editor.getState().splitAtPlayhead(),
});
```

- Registered commands appear in Preferences → Shortcuts → **Plugins** group, where users can change or remove the keys.
- Key names use the `KeyboardEvent.code` format — `KeyA`, `Digit1`, `F5`, `Space` — with `Ctrl+` `Shift+` `Alt+` prepended.

---

## 5. Reading and writing the editor (`api.editor`)

```js
const s = api.editor.getState();
s.project.clips;            // all clips
s.playhead;                 // playhead (seconds)
s.selectedIds;              // ids of the selected clips
s.setPlayhead(10);          // move the playhead
s.addText();                // add a text clip
s.splitAtPlayhead();        // split

// Edit the project directly (undoable with Ctrl+Z)
api.editor.edit((p) => {
  const c = p.clips.find((x) => x.id === s.selectedClipId);
  if (c) c.transform.scale = 1.5;
});

api.editor.subscribe((state, prev) => { /* whenever the state changes */ });
```

- `getState()` is a **snapshot of the current state**. Don't hold on to it; call it again whenever you need it.
- See the full list of actions with `Object.keys(api.editor.getState())`. The main ones are in `EditorState` in `ezedit-plugin.d.ts`.
- Don't mutate project data directly. Use `api.editor.edit(...)` or actions like `updateClip` and `updateTransform` (this keeps undo and auto-save working).

---

## 6. Extending the engine (`api.engine`)

### 6-1. Video effects

A per-clip effect that users pick in the clip inspector → **Plugin** → "Add effect".
Just declare `params` and **controls** such as sliders, checkboxes and colour pickers are **created automatically**; the values are saved in the project.

```js
api.engine.addVideoEffect({
  id: "mono",
  name: "Black & white (adjustable)",
  params: [
    { key: "amount", label: "Amount", type: "number", min: 0, max: 100, default: 100, unit: "%" },
    { key: "tint", label: "Tint", type: "color", default: "#ffffff" },
  ],

  // Preview: ctx is a canvas on which this clip's picture is already drawn.
  canvas(ctx, frame, p) {
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.filter = `grayscale(${p.amount}%)`;
    ctx.drawImage(ctx.canvas, 0, 0);
    ctx.restore();
  },

  // Export: an ffmpeg filter string. An approximation is fine if the result can't match exactly.
  ffmpeg(p) {
    return `hue=s=${(1 - p.amount / 100).toFixed(3)}`;
  },
});
```

**Parameter types** (`ParamDef.type`)

| type | Control | Value | Properties used |
|---|---|---|---|
| `"number"` (default) | Slider + number input | number | `min` `max` `step` `unit` `default` |
| `"boolean"` | Checkbox | boolean | `default` |
| `"select"` | Dropdown | string / number | `options` (a value or `{ value, label }`) |
| `"color"` | Colour picker | `"#rrggbb"` | `default` |
| `"text"` | Text input | string | `default` |

**canvas(ctx, frame, params) rules**

- `ctx.canvas` is a temporary canvas the size of the clip's picture (`frame.width × frame.height`) with the clip's picture already on it. The result is used before the transform (position, scale, rotation, opacity), mask and blending.
- Ways to change the picture: `ctx.filter` + drawing itself (example above), `getImageData` → modify pixels → `putImageData`, drawing new shapes on top, and so on.
- For effects that change over time use `frame.time` (seconds relative to the clip) or `frame.timelineTime`.
- **It is called on every frame.** Avoid heavy computation and prefer built-ins such as `ctx.filter` when possible.

**ffmpeg(params, info) rules**

- Return one filter string or an array of strings. If you return nothing (or don't define it), the effect is **not applied to the export**, and an "preview-only effect" warning appears when exporting.
- The preview (canvas) and the export (ffmpeg) can't be exactly identical. Match them as closely as you can.
- Escape any text you put in a filter yourself (`:` `,` `'` and so on).

### 6-2. Preview drawing hooks (preview only)

```js
api.engine.onAfterDraw((ctx, { width, height, time }) => {
  ctx.fillStyle = "rgba(255,255,255,.6)";
  ctx.font = "24px sans-serif";
  ctx.fillText("T " + time.toFixed(2), 20, 40);
});
```

There are `onBeforeDraw` (right after the background) and `onAfterDraw` (after all clips), meant for things like guides and watermark previews. **They are not used in the export.**

### 6-3. Changing the export command (advanced)

```js
api.events.on("export:args", (args, settings) => {
  // args: the array of arguments passed to ffmpeg. Return a new array to run that instead.
  return [...args.slice(0, -1), "-metadata", "comment=made with plugin", args[args.length - 1]];
});
```

The last argument (the output file path) is normally at the end. If you change things wrongly the export will fail, so always test.

---

## 7. Events (`api.events`)

| Name | Arguments | When |
|---|---|---|
| `app:ready` | – | After the plugins have been (re)loaded |
| `project:changed` | project | Every time the project changes (called often) |
| `playhead:changed` | seconds | The playhead moves (every frame during playback) |
| `selection:changed` | clips | The selection changes |
| `export:args` | args, settings | Just before export; return a new array to replace it |
| `export:done` | path | Export finished |

Keep handlers light. Modifying the project inside `project:changed` / `playhead:changed` can cause an infinite loop.

---

## 8. Storage, files and logs

```js
api.storage.set("count", 3);          // plugin-private storage (JSON)
api.storage.get("count", 0);

await api.fs.readText("C:/data/a.txt");
await api.fs.writeText("C:/data/b.txt", "contents");
await api.fs.readPluginFile("preset.json"); // a file inside my plugin folder

api.log("debug value", 123);          // console + log file
```

---

## 9. Recipes (copy as they are)

**A. A button that scales the selected clips by 1.2×**

```js
api.ui.addToolbarButton({
  id: "zoom12", title: "Scale 1.2×", icon: "ZoomIn",
  onClick() {
    const ids = api.editor.getState().selectedIds;
    api.editor.edit((p) => p.clips.filter((c) => ids.includes(c.id)).forEach((c) => (c.transform.scale *= 1.2)));
  },
});
```

**B. A vignette (darker edges) effect**

```js
api.engine.addVideoEffect({
  id: "vignette", name: "Vignette (example)",
  params: [{ key: "strength", label: "Strength", min: 0, max: 100, default: 50, unit: "%" }],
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

**C. Right-click a clip → "Append length to name"**

```js
api.ui.addClipMenuItem({
  id: "name-len", label: "Append length to name",
  onClick(clip) {
    api.editor.edit((p) => {
      const c = p.clips.find((x) => x.id === clip.id);
      if (c) c.name = (c.name ?? "Clip") + " (" + c.duration.toFixed(1) + "s)";
    });
  },
});
```

**D. A marker at the playhead with a shortcut**

```js
api.commands.register({
  id: "quick-marker", label: "Quick marker", keys: ["Ctrl+Shift+KeyM"],
  run: () => api.editor.getState().addMarker(),
});
```

**E. App colour theme**

```js
api.ui.setCssVars({ "--accent": "#9ad0ff", "--accent-strong": "#6fb3f0", "--accent-rgb": "154, 208, 255" });
```

---

## 10. Safety and cautions

- **Plugins run with the same permissions as the app.** They can read and write files, change projects and access the network. Only enable plugins from sources you know. That is why a new plugin always starts **disabled** and a warning is shown when you enable it.
- Errors in plugin code show up as notifications and the app keeps running (the same error is only reported once every few seconds). If things get very slow, turn the plugin off.
- The project file stores the effect id (`pluginId:effectId`) and its values. The project still opens if the plugin is missing or off; the effect is shown as "(plugin off)" and isn't applied. Don't change an effect id once you have released it.
- `api.internals` is an unrestricted way into the app's internals. It may change in app updates, so use it only when you really have to.
- When `apiVersion` goes up, old plugins may stop working. Put `"apiVersion": 1` in your plugins.

## 11. Troubleshooting

| Symptom | Check |
|---|---|
| Not in the list | Is there a `plugin.json` in the folder, and is the plugins folder in Preferences correct? |
| "activate function must be exported" | Is it of the form `export default { activate(api) { … } }`? |
| Enabled but nothing shows | Inspector sections only appear in the 'Plugin' tab when a clip is selected. Also check the `when` condition |
| Effect doesn't appear in the export | Does `ffmpeg()` return a filter string? Check the export warnings |
| Changes have no effect | Turn on Developer mode or press "Reload" |
| Error details | Preferences → Application → Open log folder, or the F12 console |

---

## 12. Asking an AI (vibe coding)

1. Create a folder with Preferences → Plugins → **Create new plugin**, and turn on **Developer mode**.
2. Paste the contents of `PLUGIN_GUIDE.md` and `ezedit-plugin.d.ts` into an AI assistant (Claude, ChatGPT, etc.) and ask like this:

```
Read the attached EZ EDIT plugin guide and type file, and write a single-file index.js plugin.
- Rules: export default { activate(api) {…} }, no imports of other files/packages, no JSX (use api.h), no external libraries.
- What to build: (describe the feature you want in detail here. Example: "Add a film grain effect to the selected video clip.
  With a strength slider. Use canvas for the preview and ffmpeg's noise filter for the export.")
- Give me plugin.json as well.
```

3. Paste the code into `index.js` and save; Developer mode reloads it automatically.
4. If an error occurs, show the message from the notification to the AI as is and ask it to fix it.

**Things AI often gets wrong (worth adding to your prompt)**

- It tries to `import` other files/packages → say explicitly: single file, no imports
- It uses JSX → only `api.h("div", props, …children)` works
- It assigns project data directly → it must use `api.editor.edit(draft => …)` for undo to work
- It creates and returns a new canvas in an effect's `canvas` → the return value is ignored; draw directly on `ctx`
- It leaves out the effect's `ffmpeg` → it isn't applied to the export (fine if the effect is preview-only)
