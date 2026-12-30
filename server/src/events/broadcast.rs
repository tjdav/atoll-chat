use tokio::sync::broadcast;

pub const ROOM_EVENT_BROADCAST_CAPACITY: usize = 1024;

#[derive(Clone, Debug)]
pub struct RoomEventEnvelope {
    pub room_id: String,
    pub event: String,
    pub data: serde_json::Value,
}

#[derive(Clone)]
pub struct RoomEventBroadcast {
    sender: broadcast::Sender<RoomEventEnvelope>,
}

impl RoomEventBroadcast {
    pub fn new(capacity: usize) -> Self {
        let (sender, _) = broadcast::channel(capacity);
        Self { sender }
    }

    pub fn publish(&self, envelope: RoomEventEnvelope) {
        let _ = self.sender.send(envelope);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<RoomEventEnvelope> {
        self.sender.subscribe()
    }
}

impl Default for RoomEventBroadcast {
    fn default() -> Self {
        Self::new(ROOM_EVENT_BROADCAST_CAPACITY)
    }
}
