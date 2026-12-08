//! Persistent settings for BetterSPICE's own local agent control API and the MCP client snippet shown in the UI.
//!
//! The file contains no token and no credentials. It is separate from every MCP client's own configuration: this
//! module only reads and writes BetterSPICE's `agent-api.json` under `%APPDATA%/BetterSPICE` (or the platform config
//! directory). Keeping the file small and typed prevents a malformed or unknown field from silently resetting the
//! listener or overwriting unrelated user configuration.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

/// Default loopback control-API port. It must stay aligned with `bs_cli::mcp::DEFAULT_PORT`.
pub const DEFAULT_AGENT_PORT: u16 = 47800;

/// Current settings-file schema version, written as `"version": 1`.
const SETTINGS_VERSION: u32 = 1;

/// 返回不关联任何模型或厂商的默认客户端显示名称。
fn default_agent_name() -> String {
    "MCP Client".to_string()
}

/// User-editable desktop Agent settings.
///
/// `enabled` controls whether the desktop app starts its own WebSocket listener; `port` is the requested local TCP
/// port. `command` and `agent_name` only populate the copyable `bspice mcp` JSON snippet and do not launch a client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentSettings {
    /// Whether the app should accept local Agent connections. Defaults to true to preserve existing behaviour.
    pub enabled: bool,
    /// Requested loopback TCP port, 1..=65535. Environment variable `BSPICE_PORT` can override it at process start.
    pub port: u16,
    /// Executable command or absolute path placed in the MCP client's `command` field. Defaults to `bspice`.
    pub command: String,
    /// Display name passed as `BSPICE_AGENT_NAME`, which appears in Activity and the AI pointer.
    #[serde(default = "default_agent_name")]
    pub agent_name: String,
}

impl Default for AgentSettings {
    /// Build neutral defaults: service enabled, port 47800, `bspice` on PATH, name `MCP Client`.
    ///
    /// Background: existing installations had no settings file, so reading a missing file must produce usable
    /// defaults without associating the local service with any particular model or vendor. No disk write happens here.
    ///
    /// # Returns
    /// A new [`AgentSettings`] with `enabled = true`, `port = 47800`, `command = "bspice"` and `agent_name = "MCP Client"`.
    ///
    /// # Example
    /// ```
    /// let s = AgentSettings::default();
    /// assert!(s.enabled);
    /// assert_eq!(s.port, 47800);
    /// ```
    fn default() -> Self {
        Self {
            enabled: true,
            port: DEFAULT_AGENT_PORT,
            command: "bspice".to_string(),
            agent_name: default_agent_name(),
        }
    }
}

/// Location of `agent-api.json` in BetterSPICE's per-user configuration directory.
///
/// The directory is the same one used by the parts library and log file. This function performs no filesystem I/O.
///
/// # Returns
/// An absolute or environment-derived [`PathBuf`] ending in `BetterSPICE/agent-api.json`.
///
/// # Example
/// ```
/// let p = settings_path();
/// assert!(p.file_name().unwrap() == "agent-api.json");
/// ```
pub fn settings_path() -> PathBuf {
    bs_cli::hub::config_dir().join("agent-api.json")
}

/// Validate and normalise values received from the management UI.
///
/// The command/path and Agent name are trimmed, but interior spaces and executable paths are preserved. The Agent
/// name is additionally sanitised by the Hub when a real connection is made; this early check rejects empty or
/// absurdly long labels before they are persisted. An empty command is rejected because the generated client JSON
/// would be unusable.
///
/// # Parameters
/// - `input`: candidate settings supplied by the Tauri command. Missing optional fields are not accepted here; the
///   UI always sends the complete object returned by [`load`].
///
/// # Returns
/// `Ok(AgentSettings)` containing trimmed values and a port in 1..=65535.
///
/// # Errors
/// Returns a user-readable English error when the port is zero, the command is empty or longer than 1024 bytes, or
/// the Agent name is empty or longer than 80 UTF-8 bytes. Callers must not save invalid input.
///
/// # Example
/// ```
/// let s = validate(AgentSettings { port: 47801, ..Default::default() })?;
/// assert_eq!(s.port, 47801);
/// ```
pub fn validate(input: AgentSettings) -> Result<AgentSettings, String> {
    let command = input.command.trim().to_string();
    if command.is_empty() {
        return Err("The MCP command cannot be empty. Use `bspice` or the full path to bspice.exe.".into());
    }
    if command.len() > 1024 {
        return Err("The MCP command/path is too long (maximum 1024 bytes).".into());
    }
    let mut agent_name = input.agent_name.trim().to_string();
    // 旧版本把特定模型名称作为默认值。仅迁移这个精确的旧默认值，用户自定义名称保持不变。
    if agent_name == "Claude" {
        agent_name = "MCP Client".to_string();
    }
    if agent_name.is_empty() {
        return Err("The Agent display name cannot be empty.".into());
    }
    if agent_name.len() > 80 {
        return Err("The Agent display name is too long (maximum 80 UTF-8 bytes).".into());
    }
    if input.port == 0 {
        return Err("The control-API port must be between 1 and 65535.".into());
    }
    Ok(AgentSettings { enabled: input.enabled, port: input.port, command, agent_name })
}

/// Read and validate `agent-api.json`, falling back to defaults only when the file does not exist.
///
/// Missing files are normal for older installations. Existing but unreadable, non-UTF-8, oversized, malformed or
/// invalid files produce an error instead of being overwritten, because silently replacing them could destroy a
/// user's intentional configuration and make a port conflict look fixed.
///
/// # Returns
/// `Ok((settings, path))`; `settings` is the typed configuration and `path` is the file it came from. For a missing
/// file, the returned settings are defaults and `path` is still the expected future write location.
///
/// # Errors
/// Returns a descriptive string when reading or parsing fails, the root is not a JSON object, `version` is
/// unsupported, or a known field has an invalid type/value. Unknown extra fields are ignored by serde.
///
/// # Example
/// ```
/// let (settings, path) = load()?;
/// println!("{}: port {}", path.display(), settings.port);
/// ```
pub fn load() -> Result<(AgentSettings, PathBuf), String> {
    let path = settings_path();
    if !path.exists() {
        return Ok((AgentSettings::default(), path));
    }
    let text = bs_cli::fsx::read_text(&path)?;
    let raw: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Cannot parse {}: {e}. Fix the JSON or move that file aside, then retry. It was not overwritten.", path.display()))?;
    let Some(obj) = raw.as_object() else {
        return Err(format!("Cannot read {}: the settings root must be a JSON object.", path.display()));
    };
    if let Some(version) = obj.get("version") {
        if version.as_u64() != Some(SETTINGS_VERSION as u64) {
            return Err(format!("Cannot read {}: unsupported settings version {version}. Expected {SETTINGS_VERSION}.", path.display()));
        }
    }
    let settings: AgentSettings = serde_json::from_value(raw)
        .map_err(|e| format!("Cannot read {}: {e}. The file was not changed.", path.display()))?;
    Ok((validate(settings)?, path))
}

/// Atomically persist settings without storing the Agent token.
///
/// The parent configuration directory is created if needed. JSON is pretty-printed and includes `version` for future
/// migrations. `bs_cli::fsx::write_text` stages and replaces the file so a crash cannot leave half-written JSON.
///
/// # Parameters
/// - `settings`: already validated values to serialise; this function validates once more to protect internal callers.
///
/// # Returns
/// `Ok(PathBuf)` with the exact settings-file path after a successful write.
///
/// # Errors
/// Returns the same validation errors as [`validate`], or an I/O error if the directory cannot be created or the
/// atomic write fails. A failed write does not modify the previously saved JSON.
///
/// # Example
/// ```
/// let (mut s, _) = load()?;
/// s.port = 47801;
/// let path = save(s)?;
/// assert!(path.exists());
/// ```
pub fn save(settings: AgentSettings) -> Result<PathBuf, String> {
    let settings = validate(settings)?;
    let path = settings_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("Cannot create the BetterSPICE settings folder {}: {e}.", dir.display()))?;
    }
    let mut raw = serde_json::to_value(&settings).map_err(|e| format!("Cannot serialise Agent settings: {e}."))?;
    raw.as_object_mut().expect("AgentSettings serialises to an object").insert(
        "version".to_string(),
        Value::from(SETTINGS_VERSION),
    );
    let text = serde_json::to_string_pretty(&raw).map_err(|e| format!("Cannot serialise Agent settings: {e}."))?;
    bs_cli::fsx::write_text(&path, &text)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verify that omitted fields retain the original defaults and that port zero is rejected.
    ///
    /// Background: older or hand-written settings may contain only one field; serde's `default` must apply per field.
    /// The test is pure and does not touch the user's real AppData.
    ///
    /// # Returns
    /// No value; panics if deserialisation or validation behaves incorrectly.
    ///
    /// # Example
    /// `cargo test -p betterspice agent_settings::tests::defaults_and_validation`.
    #[test]
    fn defaults_and_validation() {
        let s: AgentSettings = serde_json::from_str(r#"{"port":47801}"#).unwrap();
        assert!(s.enabled);
        assert_eq!(s.port, 47801);
        assert_eq!(s.command, "bspice");
        assert_eq!(s.agent_name, "MCP Client");
        assert_eq!(validate(AgentSettings { port: 0, ..Default::default() }).unwrap_err().contains("1 and 65535"), true);
        assert!(validate(AgentSettings { command: "  ".into(), ..Default::default() }).is_err());
        assert!(validate(AgentSettings { agent_name: "   ".into(), ..Default::default() }).is_err());
        let trimmed = validate(AgentSettings { command: "  C:\\Tools\\bspice.exe  ".into(), agent_name: " MCP Client ".into(), ..Default::default() }).unwrap();
        assert_eq!(trimmed.command, "C:\\Tools\\bspice.exe");
        assert_eq!(trimmed.agent_name, "MCP Client");
    }

    /// Verify the generated JSON never contains a token and preserves executable path/name semantics.
    ///
    /// Background: the snippet is shown on screen and copied into client configs, so accidentally including the
    /// control token would leak full circuit-control permission. This test only checks the typed fields used by the UI.
    ///
    /// # Returns
    /// No value; panics if the command or Agent name is altered unexpectedly.
    ///
    /// # Example
    /// `cargo test -p betterspice agent_settings::tests::snippet_fields`.
    #[test]
    fn snippet_fields() {
        let s = validate(AgentSettings { command: "C:\\Program Files\\BetterSPICE\\bspice.exe".into(), agent_name: "Test Agent".into(), ..Default::default() }).unwrap();
        assert!(!s.command.contains("token"));
        assert_eq!(s.agent_name, "Test Agent");
    }
}
