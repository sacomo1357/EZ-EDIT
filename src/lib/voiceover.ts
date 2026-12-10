import { useStore } from "../store";
import { backend, basename, inTauri } from "./backend";
import { uid } from "./time";
import type { MediaItem } from "../types";
import { _t } from "./i18n";

/** Live capture state; one take at a time. */
interface Take {
  stream: MediaStream;
  ctx: AudioContext;
  node: ScriptProcessorNode;
  chunks: Float32Array[];
  /** timeline position where the take starts */
  at: number;
  startedPlayback: boolean;
}

let take: Take | null = null;

/** Mono 16-bit PCM WAV file from float samples. */
function encodeWav(chunks: Float32Array[], sampleRate: number): Uint8Array {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++, o += 2) {
      const s = Math.max(-1, Math.min(1, c[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return new Uint8Array(buf);
}

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const isRecording = () => take != null;

/** Starts recording the default microphone at the playhead (and plays the timeline so the take lines up with the picture). */
export async function startVoiceover() {
  const s = useStore.getState();
  if (take) return;
  if (!inTauri) return s.notify(_t("녹음은 데스크톱 앱에서만 사용할 수 있습니다"), "error");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    return s.notify(_t("마이크를 사용할 수 없습니다. 마이크 연결과 Windows의 마이크 접근 권한을 확인하세요"), "error");
  }
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  // ScriptProcessor is deprecated but works everywhere and keeps this dependency-free
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  node.onaudioprocess = (e) => void chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  const mute = ctx.createGain();
  mute.gain.value = 0; // the processor only runs while connected to the destination; keep the mic out of the speakers
  src.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);

  const at = s.playhead;
  const startedPlayback = !s.playing;
  take = { stream, ctx, node, chunks, at, startedPlayback };
  useStore.setState({ recording: { startedAt: Date.now() } });
  if (startedPlayback) s.togglePlay();
}

/** Stops the take, saves it as a WAV and places it on an audio track where it started. */
export async function stopVoiceover() {
  const t = take;
  if (!t) return;
  take = null;
  useStore.setState({ recording: null });
  const s = useStore.getState();
  if (t.startedPlayback && s.playing) s.togglePlay();
  t.node.disconnect();
  t.stream.getTracks().forEach((tr) => tr.stop());
  const rate = t.ctx.sampleRate;
  await t.ctx.close().catch(() => {});
  if (!t.chunks.length) return s.notify(_t("녹음된 소리가 없습니다"), "error");
  try {
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const path = await backend.saveRecording(`voiceover-${stamp}.wav`, toBase64(encodeWav(t.chunks, rate)));
    const info = await backend.probe(path);
    const n = useStore.getState().project.media.filter((m) => m.name.startsWith(_t("보이스오버"))).length + 1;
    const item: MediaItem = {
      id: uid("m_"),
      path,
      name: _t("보이스오버 {0}.wav", n),
      kind: "audio",
      duration: info.duration,
      width: 0,
      height: 0,
      fps: 0,
      hasAudio: true,
      hasVideo: false,
    };
    useStore.getState().edit((p) => {
      p.media.push(item);
    });
    useStore.getState().addMediaClip(item.id, undefined, t.at);
    useStore.getState().notify(_t("녹음을 오디오 트랙에 추가했습니다 ({0})", basename(path)));
  } catch (e) {
    useStore.getState().notify(_t("녹음 저장 실패: {0}", e), "error");
  }
}

export function toggleVoiceover() {
  return take ? stopVoiceover() : startVoiceover();
}
