use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use webauthn_rs::prelude::{PasskeyAuthentication, PasskeyRegistration};

pub const PASSKEY_TTL: Duration = Duration::from_secs(300);

pub struct PendingPasskeyRegistration {
    pub user_id: String,
    pub name: String,
    pub state: PasskeyRegistration,
    pub created_at: Instant,
}

pub struct PendingPasskeyAuthentication {
    pub state: PasskeyAuthentication,
    pub created_at: Instant,
}

/// In-memory ceremony store, like the OPAQUE login/registration stores: the
/// WebAuthn state must never round-trip through the client.
#[derive(Clone)]
pub struct PasskeyStore {
    registrations: Arc<Mutex<HashMap<String, PendingPasskeyRegistration>>>,
    authentications: Arc<Mutex<HashMap<String, PendingPasskeyAuthentication>>>,
}

impl PasskeyStore {
    pub fn new() -> Self {
        Self {
            registrations: Arc::new(Mutex::new(HashMap::new())),
            authentications: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn insert_registration(&self, id: String, pending: PendingPasskeyRegistration) {
        let mut store = self.registrations.lock().expect("lock poisoned");
        store.retain(|_, p| p.created_at.elapsed() < PASSKEY_TTL);
        store.insert(id, pending);
    }

    pub fn take_registration(&self, id: &str) -> Option<PendingPasskeyRegistration> {
        let mut store = self.registrations.lock().expect("lock poisoned");
        store
            .remove(id)
            .filter(|pending| pending.created_at.elapsed() < PASSKEY_TTL)
    }

    pub fn insert_authentication(&self, id: String, pending: PendingPasskeyAuthentication) {
        let mut store = self.authentications.lock().expect("lock poisoned");
        store.retain(|_, p| p.created_at.elapsed() < PASSKEY_TTL);
        store.insert(id, pending);
    }

    pub fn take_authentication(&self, id: &str) -> Option<PendingPasskeyAuthentication> {
        let mut store = self.authentications.lock().expect("lock poisoned");
        store
            .remove(id)
            .filter(|pending| pending.created_at.elapsed() < PASSKEY_TTL)
    }
}

impl Default for PasskeyStore {
    fn default() -> Self {
        Self::new()
    }
}
