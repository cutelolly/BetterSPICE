//! AI 工作区的受控文件读取：只允许工程相关文本文件，并限制大小。
//! 与 `read_text` 分开，避免扩大窗口脚本可读的通用文件范围。
use std::path::Path;

const READABLE: &[&str] = &["bsc", "json", "bspart", "bssym", "cir", "net", "sp", "log", "txt", "md", "csv"];
const MAX_BYTES: u64 = 256 * 1024;

#[tauri::command]
pub fn ai_read_text(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !READABLE.contains(&ext.as_str()) {
        let allowed = READABLE.iter().map(|e| format!(".{e}")).collect::<Vec<_>>().join(", ");
        return Err(format!("The AI file reader only opens project text files ({allowed}); {path} is not one."));
    }
    let meta = std::fs::metadata(p).map_err(|e| format!("Cannot read {path}: {e}"))?;
    if meta.len() > MAX_BYTES {
        return Err(format!("{path} is {} bytes; the AI file reader is limited to 256 KiB.", meta.len()));
    }
    crate::commands::read_text_file(p)
}
