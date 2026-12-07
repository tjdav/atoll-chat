use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use atoll_native_core::{BiometricState, SecretStore};
use tauri::{Emitter, State};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;

pub struct NativeState {
    secrets: Arc<SecretStore>,
}

fn biometrics(state: &State<'_, NativeState>) -> BiometricState {
    BiometricState::from_shared(Arc::clone(&state.secrets))
}

fn fallback_pin() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.subsec_nanos())
        .unwrap_or(0);
    format!("{:06}", nanos % 1_000_000)
}

#[tauri::command]
fn secure_storage_get(key: String, state: State<'_, NativeState>) -> Option<String> {
    state.secrets.get(&key)
}

#[tauri::command]
fn secure_storage_set(key: String, value: String, state: State<'_, NativeState>) -> bool {
    state.secrets.set(&key, &value).is_ok()
}

#[tauri::command]
fn secure_storage_delete(key: String, state: State<'_, NativeState>) -> bool {
    state.secrets.delete(&key).unwrap_or(false)
}

#[tauri::command]
fn secure_storage_clear(state: State<'_, NativeState>) -> bool {
    state.secrets.clear().is_ok()
}

#[tauri::command]
fn biometrics_available() -> bool {
    BiometricState::capability()
}

#[tauri::command]
fn biometrics_enrol(pin: Option<String>, state: State<'_, NativeState>) -> Result<bool, String> {
    biometrics(&state).enrol(&pin.unwrap_or_else(fallback_pin))
}

#[tauri::command]
fn biometrics_verify(pin: Option<String>, state: State<'_, NativeState>) -> Result<bool, String> {
    biometrics(&state).verify(&pin.unwrap_or_default())
}

#[tauri::command]
fn biometrics_wipe_pin(state: State<'_, NativeState>) -> bool {
    biometrics(&state).wipe().is_ok()
}

#[tauri::command]
fn pickers_file(app: tauri::AppHandle) -> Option<String> {
    app.dialog().file().blocking_pick_file().map(|path| path.to_string())
}

#[tauri::command]
fn pickers_image(app: tauri::AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp"])
        .blocking_pick_file()
        .map(|path| path.to_string())
}

#[tauri::command]
fn pickers_camera() -> Option<String> {
    None
}

#[tauri::command]
fn pickers_contact() -> Option<String> {
    None
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .manage(NativeState {
            secrets: Arc::new(SecretStore::new()),
        })
        .setup(|app| {
            app.deep_link().on_open_url({
                let handle = app.handle().clone();
                move |event| {
                    if let Some(url) = event.urls().into_iter().next() {
                        let _ = handle.emit("atoll:deep-link", url.to_string());
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            secure_storage_get,
            secure_storage_set,
            secure_storage_delete,
            secure_storage_clear,
            biometrics_available,
            biometrics_enrol,
            biometrics_verify,
            biometrics_wipe_pin,
            pickers_file,
            pickers_image,
            pickers_camera,
            pickers_contact
        ])
        .run(tauri::generate_context!())
        .expect("error while running Atoll Chat");
}
