//! MCP 工具清单：把 bs-cli 注册的 MCP 工具原样交给前端 AI 工作区。
//! 前端据此生成模型可调用的 tools 定义，保证聊天中的工具能力与本地 MCP 一致。
use serde_json::Value;

#[tauri::command]
pub fn mcp_tools() -> Value {
    serde_json::json!({ "tools": bs_cli::mcp::tools() })
}
