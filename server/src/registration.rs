use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const REGISTRATION_TTL: Duration = Duration::from_secs(300);
pub const INVITE_TICKET_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone)]
pub struct PendingRegistration {
    pub username_token: String,
    pub credential_id: [u8; 64],
    pub client_id: Option<String>,
    pub platform: Option<String>,
    pub created_at: Instant,
    pub invite_ticket: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InviteTicket {
    pub invite_code: String,
    pub created_at: Instant,
}

#[derive(Debug, Clone)]
pub struct RegistrationStore {
    inner: Arc<Mutex<HashMap<String, PendingRegistration>>>,
    invite_tickets: Arc<Mutex<HashMap<String, InviteTicket>>>,
}

impl RegistrationStore {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            invite_tickets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Store a short-lived invite-validation ticket after ALTCHA + code validation succeeds.
    pub fn insert_invite_ticket(&self, ticket: String, invite_code: String) {
        let mut tickets = self.invite_tickets.lock().expect("lock poisoned");
        tickets.retain(|_, t| t.created_at.elapsed() < INVITE_TICKET_TTL);
        tickets.insert(
            ticket,
            InviteTicket {
                invite_code,
                created_at: Instant::now(),
            },
        );
    }

    /// Inspect a ticket without consuming it (used at register/start).
    pub fn invite_ticket_code(&self, ticket: &str) -> Option<String> {
        let mut tickets = self.invite_tickets.lock().expect("lock poisoned");
        match tickets.get(ticket) {
            Some(entry) if entry.created_at.elapsed() < INVITE_TICKET_TTL => {
                Some(entry.invite_code.clone())
            }
            Some(_) => {
                tickets.remove(ticket);
                None
            }
            None => None,
        }
    }

    /// Consume a ticket (used at register/finish).
    pub fn take_invite_ticket(&self, ticket: &str) -> Option<InviteTicket> {
        let mut tickets = self.invite_tickets.lock().expect("lock poisoned");
        let entry = tickets.remove(ticket)?;
        if entry.created_at.elapsed() < INVITE_TICKET_TTL {
            Some(entry)
        } else {
            None
        }
    }

    pub fn insert(&self, id: String, pending: PendingRegistration) {
        let mut store = self.inner.lock().expect("lock poisoned");
        // Opportunistically purge expired entries on each insert
        store.retain(|_, p| p.created_at.elapsed() < REGISTRATION_TTL);
        store.insert(id, pending);
    }

    pub fn take(&self, id: &str) -> Option<PendingRegistration> {
        let mut store = self.inner.lock().expect("lock poisoned");
        if let Some(pending) = store.remove(id) {
            if pending.created_at.elapsed() < REGISTRATION_TTL {
                Some(pending)
            } else {
                None
            }
        } else {
            None
        }
    }

    pub fn purge_expired(&self, max_age: Duration) -> usize {
        let mut store = self.inner.lock().expect("lock poisoned");
        let initial_len = store.len();
        store.retain(|_, p| p.created_at.elapsed() < max_age);
        initial_len - store.len()
    }
}

impl Default for RegistrationStore {
    fn default() -> Self {
        Self::new()
    }
}
