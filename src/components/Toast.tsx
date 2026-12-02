import { useStore } from "../store";

export default function Toast() {
  const toast = useStore((s) => s.toast);
  if (!toast) return null;
  return (
    <div className={`toast ${toast.kind}`} onClick={() => useStore.setState({ toast: null })}>
      {toast.text}
    </div>
  );
}
