# lang — UI translations

One JSON file per language (`ko.json`, `en.json`, …). The app finds every `*.json` in this folder
automatically, and each one appears in **Preferences → General → Display language**.

```json
{
  "name": "English",
  "strings": {
    "저장": "Save",
    "자막 {0}개를 배치했습니다": "Placed {0} subtitles"
  }
}
```

* The **key is the Korean source text** used in the code, so `ko.json` is the master list
  (edit its values to change the Korean wording).
* `{0}`, `{1}` … are placeholders filled in by the program. Keep them, but you may reorder them.
* A key that is missing from a language file falls back to the Korean text. An empty value `""` shows nothing.
* Some strings are fragments (for example `"개"` = the counter "items"); they are joined with numbers
  in the UI, so translate them so the whole line reads naturally.

## Adding a language

1. Copy `en.json` to e.g. `ja.json` and change `"name"` to the language's own name (`"日本語"`).
2. Translate the values (leave the keys alone).
3. Optional: translate the plugin docs too — copy `docs/PLUGIN_GUIDE.en.md` to `docs/PLUGIN_GUIDE.ja.md` and
   `docs/ezedit-plugin.en.d.ts` to `docs/ezedit-plugin.ja.d.ts`. New plugins get the files for the current
   language (Korean uses `PLUGIN_GUIDE.md` / `ezedit-plugin.d.ts`; a language without its own files gets English).
4. Restart the dev server / rebuild. The language shows up in the picker; choosing it reloads the app.

## Messages from the Rust side

Errors raised by `src-tauri` stay in Korean in Rust. The Korean texts are listed in `src/lib/rustMessages.ts`
(`{0}` = the dynamic part) and translated in the UI, so every entry there also needs a line in each language file.
The plugin template (`src/lib/plugins/template.ts`) is translated through the same catalogs.

New UI text in the code is written as `_t("한국어 문구")` (import from `src/lib/i18n`); add the same key to
`ko.json` and the other language files.
