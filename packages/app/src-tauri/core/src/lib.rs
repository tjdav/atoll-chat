//! Pure native storage and biometrics logic.
//!
//! This crate intentionally has no Tauri or GUI dependencies so it can be
//! unit-tested on headless Linux with `cargo test -p atoll-native-core`.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

const SERVICE: &str = "chat.atoll.app";
const INDEX_KEY: &str = "__atoll_index__";
const PIN_KEY: &str = "biometrics.pin";
const ENROLLED_KEY: &str = "biometrics.enrolled";

static FALLBACK_STORE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn fallback_store() -> &'static Mutex<HashMap<String, String>> {
    FALLBACK_STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_unavailable(err: &keyring::Error) -> bool {
    matches!(
        err,
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_)
    )
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// OS-keychain-backed secret store with an automatic `OnceLock` in-memory fallback
/// on `PlatformFailure` / `NoStorageAccess` and an `ATOLL_FORCE_MEMORY_STORE=1` hook.
pub struct SecretStore {
    force_memory: bool,
    isolated: bool,
    cache: Mutex<HashMap<String, String>>,
    keys: Mutex<HashSet<String>>,
}

impl Default for SecretStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretStore {
    /// Builds a store that uses the OS keychain unless
    /// `ATOLL_FORCE_MEMORY_STORE=1` is set or the backend is unavailable.
    pub fn new() -> Self {
        let force_memory = std::env::var("ATOLL_FORCE_MEMORY_STORE")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        Self {
            force_memory,
            isolated: false,
            cache: Mutex::new(HashMap::new()),
            keys: Mutex::new(HashSet::new()),
        }
    }

    /// Test/headless constructor that never touches the OS keychain or process-global fallback.
    pub fn memory_only() -> Self {
        Self {
            force_memory: true,
            isolated: true,
            cache: Mutex::new(HashMap::new()),
            keys: Mutex::new(HashSet::new()),
        }
    }

    fn use_keychain(&self) -> bool {
        !self.force_memory
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, keyring::Error> {
        keyring::Entry::new(SERVICE, key)
    }

    fn read_index(&self) -> HashSet<String> {
        let mut index = locked(&self.keys).clone();
        index.remove(INDEX_KEY);

        if self.use_keychain() {
            if let Ok(entry) = self.entry(INDEX_KEY) {
                if let Ok(raw) = entry.get_password() {
                    if let Ok(values) = serde_json::from_str::<Vec<String>>(&raw) {
                        index.extend(values);
                    }
                }
            }
        }

        if !self.isolated {
            if let Some(raw) = locked(fallback_store()).get(INDEX_KEY) {
                if let Ok(values) = serde_json::from_str::<Vec<String>>(raw) {
                    index.extend(values);
                }
            }
        }

        if let Some(raw) = locked(&self.cache).get(INDEX_KEY) {
            if let Ok(values) = serde_json::from_str::<Vec<String>>(raw) {
                index.extend(values);
            }
        }

        index.remove(INDEX_KEY);
        index
    }

    fn write_index(&self) {
        let mut keys: Vec<String> = self.read_index().into_iter().collect();
        keys.sort();
        {
            let mut registry = locked(&self.keys);
            registry.clear();
            for key in &keys {
                registry.insert(key.clone());
            }
        }

        let raw = serde_json::to_string(&keys).unwrap_or_else(|_| "[]".to_string());
        locked(&self.cache).insert(INDEX_KEY.to_string(), raw.clone());
        if !self.isolated {
            locked(fallback_store()).insert(INDEX_KEY.to_string(), raw.clone());
        }

        if self.use_keychain() {
            match self.entry(INDEX_KEY).and_then(|e| e.set_password(&raw)) {
                Ok(()) => {}
                Err(err) if is_unavailable(&err) => {
                    if !self.isolated {
                        locked(fallback_store()).insert(INDEX_KEY.to_string(), raw);
                    }
                }
                Err(_) => {}
            }
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        locked(&self.cache).insert(key.to_string(), value.to_string());
        locked(&self.keys).insert(key.to_string());

        if self.use_keychain() {
            match self.entry(key).and_then(|entry| entry.set_password(value)) {
                Ok(()) => {}
                Err(err) if is_unavailable(&err) => {
                    if !self.isolated {
                        locked(fallback_store()).insert(key.to_string(), value.to_string());
                    }
                }
                Err(err) => return Err(err.to_string()),
            }
        } else if !self.isolated {
            locked(fallback_store()).insert(key.to_string(), value.to_string());
        }

        self.write_index();
        Ok(())
    }

    pub fn get(&self, key: &str) -> Option<String> {
        if let Some(value) = locked(&self.cache).get(key) {
            return Some(value.clone());
        }

        if self.use_keychain() {
            match self.entry(key).and_then(|entry| entry.get_password()) {
                Ok(value) => {
                    locked(&self.cache).insert(key.to_string(), value.clone());
                    return Some(value);
                }
                Err(err) if is_unavailable(&err) || matches!(err, keyring::Error::NoEntry) => {}
                Err(_) => {}
            }
        }

        if !self.isolated {
            if let Some(value) = locked(fallback_store()).get(key) {
                locked(&self.cache).insert(key.to_string(), value.clone());
                return Some(value.clone());
            }
        }

        None
    }

    pub fn delete(&self, key: &str) -> Result<bool, String> {
        locked(&self.cache).remove(key);
        locked(&self.keys).remove(key);
        if !self.isolated {
            locked(fallback_store()).remove(key);
        }

        if self.use_keychain() {
            match self.entry(key).and_then(|entry| entry.delete_credential()) {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(err) if is_unavailable(&err) => {}
                Err(err) => return Err(err.to_string()),
            }
        }

        self.write_index();
        Ok(true)
    }

    pub fn clear(&self) -> Result<(), String> {
        let keys = self.read_index();
        for key in &keys {
            locked(&self.cache).remove(key);
            if !self.isolated {
                locked(fallback_store()).remove(key);
            }
            if self.use_keychain() {
                if let Ok(entry) = self.entry(key) {
                    let _ = entry.delete_credential();
                }
            }
        }

        locked(&self.keys).clear();
        {
            let mut cache = locked(&self.cache);
            cache.clear();
            cache.insert(INDEX_KEY.to_string(), "[]".to_string());
        }
        if !self.isolated {
            let mut fallback = locked(fallback_store());
            fallback.clear();
            fallback.insert(INDEX_KEY.to_string(), "[]".to_string());
        }

        if self.use_keychain() {
            if let Ok(entry) = self.entry(INDEX_KEY) {
                let _ = entry.delete_credential();
            }
        }

        Ok(())
    }

    pub fn keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.read_index().into_iter().collect();
        keys.sort();
        keys
    }
}

/// Local PIN enrolment state, persisted through [`SecretStore`].
pub struct BiometricState {
    store: Arc<SecretStore>,
}

impl BiometricState {
    pub fn new() -> Self {
        Self {
            store: Arc::new(SecretStore::new()),
        }
    }

    pub fn with_store(store: SecretStore) -> Self {
        Self {
            store: Arc::new(store),
        }
    }

    pub fn from_shared(store: Arc<SecretStore>) -> Self {
        Self { store }
    }

    pub fn capability() -> bool {
        cfg!(any(target_os = "linux", target_os = "macos", target_os = "windows"))
    }

    pub fn enrolled(&self) -> bool {
        self.store.get(ENROLLED_KEY).as_deref() == Some("1")
    }

    pub fn enrol(&self, pin: &str) -> Result<bool, String> {
        if pin.len() < 4 || pin.len() > 32 {
            return Err("PIN must be between 4 and 32 characters".to_string());
        }
        self.store.set(PIN_KEY, pin)?;
        self.store.set(ENROLLED_KEY, "1")?;
        Ok(true)
    }

    pub fn verify(&self, pin: &str) -> Result<bool, String> {
        Ok(self.store.get(PIN_KEY).as_deref() == Some(pin))
    }

    pub fn wipe(&self) -> Result<(), String> {
        self.store.delete(PIN_KEY)?;
        self.store.delete(ENROLLED_KEY)?;
        Ok(())
    }
}

impl Default for BiometricState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_store_round_trips_get_set_and_delete() {
        let store = SecretStore::memory_only();
        assert_eq!(store.get("token"), None);
        store.set("token", "secret").unwrap();
        assert_eq!(store.get("token").as_deref(), Some("secret"));
        assert_eq!(store.delete("token").unwrap(), true);
        assert_eq!(store.get("token"), None);
    }

    #[test]
    fn clear_removes_every_registered_key() {
        let store = SecretStore::memory_only();
        store.set("first", "one").unwrap();
        store.set("second", "two").unwrap();
        assert_eq!(store.keys(), vec!["first".to_string(), "second".to_string()]);
        store.clear().unwrap();
        assert_eq!(store.get("first"), None);
        assert_eq!(store.get("second"), None);
        assert!(store.keys().is_empty());
    }

    #[test]
    fn biometrics_enrol_verify_and_wipe() {
        let biometrics = BiometricState::with_store(SecretStore::memory_only());
        assert!(BiometricState::capability());
        assert!(!biometrics.enrolled());
        assert_eq!(biometrics.enrol("1234").unwrap(), true);
        assert!(biometrics.enrolled());
        assert_eq!(biometrics.verify("1234").unwrap(), true);
        assert_eq!(biometrics.verify("0000").unwrap(), false);
        biometrics.wipe().unwrap();
        assert!(!biometrics.enrolled());
        assert_eq!(biometrics.verify("1234").unwrap(), false);
    }

    #[test]
    fn short_pins_are_rejected() {
        let biometrics = BiometricState::with_store(SecretStore::memory_only());
        assert!(biometrics.enrol("12").is_err());
        assert!(!biometrics.enrolled());
    }
}
