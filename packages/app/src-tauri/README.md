# Tauri wrapper (macOS, Windows, Linux)

`tauri.conf.json` is the baseline desktop wrapper configuration. The frontend is the Coralite
build output at `../dist`. CSP is intentionally unset here; Phase Q adds the final directives
(`media-src blob:`, `worker-src blob:`, `img-src https:`, S3 origin).

Native automation remains scaffold-only pending V2-V-16. `tauri-driver` + WebDriver is the intended
test path; macOS CI requires a self-hosted runner.
