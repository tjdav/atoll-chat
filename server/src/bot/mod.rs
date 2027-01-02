//! Atoll bot platform server implementation (bot-spec-v1).

pub mod acks;
pub mod assets;
pub mod attachments;
pub mod auth;
pub mod capsules;
pub mod cascade;
pub mod commands;
pub mod engine;
pub mod events;
pub mod failures;
pub mod grants;
pub mod ledger;
pub mod mls;
pub mod messages;
pub mod ops;
pub mod operators;
pub mod proxy;
pub mod runtime;
pub mod sessions;
pub mod settings;
pub mod state;
pub mod surfaces;
pub mod timers;
pub mod util;
pub mod webhooks;

pub use auth::{BotAuth, RuntimeAuth};
