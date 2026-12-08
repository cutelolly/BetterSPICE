//! AI 服务 API Key 的持久化存储。
//!
//! 普通 AI 偏好不得包含密钥。Windows 将 UTF-8 密钥经 DPAPI 绑定当前用户后写入二进制文件；
//! macOS/Linux 使用新建时即为 0600 的私有文件。这里不记录密钥正文，也不把它放入任何设置 JSON。

use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_KEY_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSecretStatus {
    pub persistent: bool,
    pub stored: bool,
    pub backend: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiSecretReply {
    #[serde(rename = "apiKey")]
    pub api_key: String,
}

fn secret_path() -> PathBuf {
    bs_cli::hub::config_dir().join("ai-service-secret.bin")
}

fn validate_key(api_key: &str) -> Result<(), String> {
    if api_key.len() > MAX_KEY_BYTES {
        return Err("API Key is too long (maximum 4096 bytes).".into());
    }
    if api_key.is_empty() {
        return Err("API Key is empty; use delete to remove a stored key.".into());
    }
    Ok(())
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            description: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            description: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(handle: *mut c_void) -> *mut c_void;
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    struct OutBlob(DataBlob);

    impl Drop for OutBlob {
        fn drop(&mut self) {
            if !self.0.pb_data.is_null() {
                unsafe { LocalFree(self.0.pb_data.cast()) };
            }
        }
    }

    fn protect(input: &[u8]) -> Result<Vec<u8>, String> {
        let mut data_in = DataBlob { cb_data: u32::try_from(input.len()).map_err(|_| "API Key is too large for DPAPI.")?, pb_data: input.as_ptr().cast_mut() };
        let mut out = DataBlob { cb_data: 0, pb_data: std::ptr::null_mut() };
        let ok = unsafe {
            CryptProtectData(&mut data_in, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 || out.pb_data.is_null() {
            return Err("Windows could not encrypt the AI API Key with DPAPI.".into());
        }
        let guard = OutBlob(out);
        let bytes = unsafe { std::slice::from_raw_parts(guard.0.pb_data, guard.0.cb_data as usize) }.to_vec();
        Ok(bytes)
    }

    fn unprotect(input: &[u8]) -> Result<Vec<u8>, String> {
        let mut data_in = DataBlob { cb_data: u32::try_from(input.len()).map_err(|_| "Stored API Key is too large.")?, pb_data: input.as_ptr().cast_mut() };
        let mut out = DataBlob { cb_data: 0, pb_data: std::ptr::null_mut() };
        let ok = unsafe {
            CryptUnprotectData(&mut data_in, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 || out.pb_data.is_null() {
            return Err("Windows could not decrypt the saved AI API Key. It may belong to another Windows user.".into());
        }
        let guard = OutBlob(out);
        Ok(unsafe { std::slice::from_raw_parts(guard.0.pb_data, guard.0.cb_data as usize) }.to_vec())
    }

    pub fn write(path: &Path, key: &str) -> Result<(), String> {
        let encrypted = protect(key.as_bytes())?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create AI settings folder: {e}"))?;
        }
        std::fs::write(path, encrypted).map_err(|e| format!("Cannot write encrypted AI API Key: {e}"))?;
        Ok(())
    }

    pub fn read(path: &Path) -> Result<String, String> {
        let encrypted = std::fs::read(path).map_err(|e| format!("Cannot read saved AI API Key: {e}"))?;
        let bytes = unprotect(&encrypted)?;
        String::from_utf8(bytes).map_err(|_| "The saved AI API Key is not valid UTF-8.".into())
    }

    pub const BACKEND: &str = "dpapi";
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    use std::io::Write;

    pub fn write(path: &Path, key: &str) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
            builder.create(dir).map_err(|e| format!("Cannot create AI settings folder: {e}"))?;
        }
        let tmp = path.with_extension(format!("new{}", std::process::id()));
        let _ = std::fs::remove_file(&tmp);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let result = options.open(&tmp).and_then(|mut file| file.write_all(key.as_bytes())).and_then(|()| std::fs::rename(&tmp, path));
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        result.map_err(|e| format!("Cannot write private AI API Key file: {e}"))
    }

    pub fn read(path: &Path) -> Result<String, String> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path).map_err(|e| format!("Cannot read saved AI API Key: {e}"))?.permissions().mode() & 0o777;
            if mode & 0o077 != 0 {
                return Err("The saved AI API Key file is accessible by other accounts. Remove it and save the key again.".into());
            }
        }
        let text = std::fs::read_to_string(path).map_err(|e| format!("Cannot read saved AI API Key: {e}"))?;
        if text.len() > MAX_KEY_BYTES {
            return Err("The saved AI API Key is too long.".into());
        }
        Ok(text)
    }

    pub const BACKEND: &str = "private-file";
}

#[tauri::command]
pub fn ai_secret_status() -> AiSecretStatus {
    let path = secret_path();
    AiSecretStatus {
        persistent: true,
        stored: path.is_file() && std::fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false),
        backend: platform::BACKEND,
    }
}

#[tauri::command]
pub fn ai_secret_get() -> Result<Option<AiSecretReply>, String> {
    let path = secret_path();
    if !path.exists() { return Ok(None); }
    let api_key = platform::read(&path)?;
    validate_key(&api_key)?;
    Ok(Some(AiSecretReply { api_key }))
}

#[tauri::command]
pub fn ai_secret_set(api_key: String) -> Result<(), String> {
    validate_key(&api_key)?;
    platform::write(&secret_path(), &api_key)
}

#[tauri::command]
pub fn ai_secret_delete() -> Result<(), String> {
    match std::fs::remove_file(secret_path()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Cannot delete saved AI API Key: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_and_oversized_keys() {
        assert!(validate_key("").is_err());
        assert!(validate_key(&"x".repeat(MAX_KEY_BYTES + 1)).is_err());
        assert!(validate_key("sk-test").is_ok());
    }

    #[test]
    fn saved_key_round_trips_through_platform_storage() {
        let dir = std::env::temp_dir().join(format!("bs-ai-secret-test-{}", std::process::id()));
        let path = dir.join("secret.bin");
        let _ = std::fs::remove_dir_all(&dir);
        platform::write(&path, "sk-unit-test-secret").unwrap();
        assert_ne!(std::fs::read(&path).unwrap(), b"sk-unit-test-secret");
        assert_eq!(platform::read(&path).unwrap(), "sk-unit-test-secret");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
