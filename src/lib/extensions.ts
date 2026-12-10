import { create } from "zustand";
import { backend, inTauri } from "./backend";
import { settings } from "./settings";

export interface ExtFile {
  name: string;
  path: string;
}

/** LUT files found in the extension folder chosen in Preferences. */
export const useExtensions = create<{ luts: ExtFile[]; scanning: boolean; scannedAt: number; error: string }>()(() => ({
  luts: [],
  scanning: false,
  scannedAt: 0,
  error: "",
}));

/** (Re)reads the extension folder. */
export async function scanExtensions() {
  if (!inTauri) {
    useExtensions.setState({ luts: [], scanning: false, scannedAt: Date.now(), error: "" });
    return;
  }
  useExtensions.setState({ scanning: true, error: "" });
  try {
    // the folder from Preferences, else the app's own plugins folder (which may not exist yet)
    const dir = settings().extDir.trim() || (await backend.pluginsDir());
    if (!(await backend.pathExists(dir))) {
      useExtensions.setState({ luts: [], scanning: false, scannedAt: Date.now(), error: "" });
      return;
    }
    const found = await backend.listExtensionFiles(dir);
    useExtensions.setState({
      luts: found.map(([name, path]) => ({ name, path })),
      scanning: false,
      scannedAt: Date.now(),
    });
  } catch (e) {
    useExtensions.setState({ luts: [], scanning: false, error: String(e) });
  }
}

/** Extension LUTs the user has not switched off. */
export function enabledLuts(luts: ExtFile[], disabled: string[]) {
  return luts.filter((l) => !disabled.includes(l.path));
}
