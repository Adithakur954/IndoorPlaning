fn main() {
    // Declaring the app's own commands makes Tauri generate `allow-…`
    // permissions for them. The built app's page is served by the bundled
    // server on http://127.0.0.1:<port>, which Tauri treats as a remote
    // origin, so commands only work when capabilities/main.json grants them.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["set_window_title", "window_action"]),
    ))
    .expect("failed to run tauri-build");
}
