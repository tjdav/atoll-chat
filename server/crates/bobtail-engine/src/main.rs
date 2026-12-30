use bobtail_engine::config::EngineConfig;

#[tokio::main]
async fn main() {
    let config = match EngineConfig::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("bobtail-engine configuration error: {e}");
            std::process::exit(2);
        }
    };
    if let Err(e) = bobtail_engine::validate_reference_catalog() {
        eprintln!("bobtail-engine catalog error: {e}");
        std::process::exit(2);
    }
    let bind = config.bind.clone();
    let app = bobtail_engine::router(config);
    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("bobtail-engine bind error: {e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("bobtail-engine serve error: {e}");
        std::process::exit(1);
    }
}
