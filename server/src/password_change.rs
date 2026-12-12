use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Pending password rotations expire quickly: the exchange takes seconds.
pub const ROTATION_TTL: Duration = Duration::from_secs(300);

/// A password change requires a session created within this window.
pub const FRESH_SESSION_WINDOW: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
pub struct PendingRotation {
    pub user_id: String,
    pub created_at: Instant,
}

/// In-memory, one-per-user pending password rotations (see docs/identity-rotation.md).
#[derive(Debug, Clone)]
pub struct PasswordRotationStore {
    inner: Arc<Mutex<HashMap<String, PendingRotation>>>,
}

impl PasswordRotationStore {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn insert(&self, id: String, pending: PendingRotation) {
        let mut store = self.inner.lock().expect("lock poisoned");
        store.retain(|_, entry| entry.created_at.elapsed() < ROTATION_TTL);
        // One pending rotation per user: a new start replaces the old one.
        store.retain(|_, entry| entry.user_id != pending.user_id);
        store.insert(id, pending);
    }

    pub fn take(&self, id: &str) -> Option<PendingRotation> {
        let mut store = self.inner.lock().expect("lock poisoned");
        let pending = store.remove(id)?;
        if pending.created_at.elapsed() < ROTATION_TTL {
            Some(pending)
        } else {
            None
        }
    }
}

impl Default for PasswordRotationStore {
    fn default() -> Self {
        Self::new()
    }
}
