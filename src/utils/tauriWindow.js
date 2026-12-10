export function invokeTauri(command, args = {}) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke === "function") return invoke(command, args);
  return Promise.resolve();
}

export function setTauriWindowTitle(title) {
  void invokeTauri("set_window_title", { title }).catch(() => {});
}
