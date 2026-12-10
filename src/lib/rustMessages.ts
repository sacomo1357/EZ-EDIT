/**
 * Messages written by the Rust side (src-tauri/src/*.rs). Rust keeps them in Korean — the source text,
 * like everywhere else — and the UI translates them when they arrive (see `_tm` in i18n.ts and the
 * `invoke` wrapper in backend.ts). "{0}" stands for the dynamic part (a Rust `{}` / `{e}`).
 * Every entry also needs a line in each /lang/*.json file.
 */
export const RUST_MESSAGES: string[] = [
  "plugin.json을 읽을 수 없습니다: {0}",
  "main 경로는 플러그인 폴더 안이어야 합니다",
  "{0} 파일이 없습니다",
  "올바르지 않은 플러그인 폴더 이름입니다",
  "플러그인 폴더를 찾을 수 없습니다",
  "열 수 없는 대상입니다",
  "FFmpeg를 찾을 수 없습니다: {0}",
  "썸네일 생성 실패",
  "필름스트립 생성 실패",
  "프록시 생성 실패",
  "스크럽 파일 생성 실패",
  "ffmpeg 출력을 열 수 없습니다",
  "이미 내보내기가 진행 중입니다",
  "FFmpeg 실행 실패: {0}",
  "stdout 없음",
  "stderr 없음",
  "ffprobe 실행 실패: {0}",
  "지원하지 않는 파일입니다: {0}",
  "오디오/비디오 스트림이 없는 파일입니다",
];
