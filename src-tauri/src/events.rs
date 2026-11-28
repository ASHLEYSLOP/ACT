//! Sends events to the page: ACT.native.on(kind, ...) receives them.

use serde_json::{json, Value};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// `fields` is a JSON object; the page gets it with "kind" added, e.g. {"kind": "run.out", "runId": 3, "text": "hi"}.
pub fn emit(kind: &str, mut fields: Value) {
    fields["kind"] = json!(kind);
    if let Some(app) = APP.get() {
        let _ = app.emit("act", fields);
    }
}
