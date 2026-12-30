use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;

#[tokio::main]
async fn main() {
    let config = match RuntimeConfig::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("atoll-bot-runtime configuration error: {e}");
            std::process::exit(2);
        }
    };
    let mut engine = match RuntimeEngine::from_config(config) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("atoll-bot-runtime startup error: {e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = engine.run_forever().await {
        eprintln!("atoll-bot-runtime exited: {e}");
        std::process::exit(1);
    }
}
