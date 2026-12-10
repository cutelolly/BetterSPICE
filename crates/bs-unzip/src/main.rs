//! `bs-unzip <zip> <dest> [--strip N]`: unpacks the model library in the Windows setups.
//!
//! Windows' own tar.exe converts each name to the system code page and skips the names that don't fit ("Archive entry
//! has empty or unreadable filename"), and it can't write paths over 260 characters. How many vendor files that loses
//! depends on the language of the PC. This one writes every name as it is in the zip, through a `\\?\` path.
//!
//! Exit code: 0 when every entry was written, 1 when any failed (each is printed, the rest are still written), 2 when
//! the zip can't be read at all or a configured extraction resource limit is exceeded. A bad checksum counts as a
//! failure and leaves no partial target file behind.
//!
//! 资源限制：默认最多写出 500,000 个文件、12 GiB 总展开内容，单个文件最多 2 GiB；旧的位置参数和
//! `--strip N` 调用保持兼容，新增 `--max-entry-bytes`、`--max-total-bytes`、`--max-files` 可覆盖默认值。
use std::fs;
use std::io;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// How many failed names are printed; the total is always printed.
const MAX_PRINTED: usize = 20;
/// 单个归档文件默认展开上限（2 GiB），远大于普通模型文本，同时阻止单条目压缩炸弹。
const DEFAULT_MAX_ENTRY_BYTES: u64 = 2 << 30;
/// 整个归档默认展开总字节上限（12 GiB），为约 2.9 GB 的官方模型库保留充足余量。
const DEFAULT_MAX_TOTAL_BYTES: u64 = 12 << 30;
/// 默认成功写出的普通文件数上限；官方模型库约 200,000 个文件，500,000 保留目录增长余量。
const DEFAULT_MAX_FILES: usize = 500_000;

#[derive(Debug, Default, PartialEq)]
struct Summary {
    files: usize,
    failed: usize,
}

/// 一次解包允许使用的文件数与展开字节额度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Limits {
    /// 单个文件的最大声明及实际写出字节数；0 表示不允许任何非空文件。
    max_entry_bytes: u64,
    /// 所有已接受非目录条目的累计声明/实际最大字节数；0 表示不允许文件内容。
    max_total_bytes: u64,
    /// 最多检查的归档条目数（含目录、路径/CRC 失败及被 `--strip` 全部跳过的条目）。
    max_files: usize,
}

impl Default for Limits {
    /// 返回模型库安装场景的保守默认额度。
    ///
    /// 背景/约束：默认值必须容纳现有约 2.9 GB、约 200,000 文件的模型库，同时显著限制异常归档。
    /// 参数：无。
    /// 返回值：单文件 2 GiB、总计 12 GiB、最多 500,000 个文件。
    /// 异常/失败行为：无。
    /// 示例：`let limits = Limits::default();`
    fn default() -> Self {
        Self {
            max_entry_bytes: DEFAULT_MAX_ENTRY_BYTES,
            max_total_bytes: DEFAULT_MAX_TOTAL_BYTES,
            max_files: DEFAULT_MAX_FILES,
        }
    }
}

/// 解包过程中区分普通条目失败和必须立即停止的资源额度错误。
#[derive(Debug)]
enum UnpackError {
    /// 归档无法打开，或本地文件系统读写失败。
    Io(io::Error),
    /// 声明大小、实际复制字节、总大小或文件数超过 [`Limits`]；不再处理后续条目。
    Limit(String),
}

impl From<io::Error> for UnpackError {
    /// 将底层 I/O 错误转换为 [`UnpackError::Io`]。
    ///
    /// 背景/约束：调用方用 `?` 传播文件和 ZIP 读取错误；资源超限使用独立变体，避免与普通条目失败混淆。
    /// 参数：`error` 为原始 I/O 错误。
    /// 返回值：保留原错误的 [`UnpackError`]。
    /// 异常/失败行为：不丢弃错误文本，不进行额外 I/O。
    /// 示例：`let e: UnpackError = io::Error::other("bad").into();`
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// 解析后的命令行参数；路径保持调用方给定形式，实际写入前再转换为长路径。
#[derive(Debug, PartialEq, Eq)]
struct Cli {
    /// ZIP 归档路径。
    zip_path: PathBuf,
    /// 解包目标目录。
    dest: PathBuf,
    /// 每个条目路径跳过的前导组件数，默认 0。
    strip: usize,
    /// 单文件、总字节和文件数限制。
    limits: Limits,
}

/// 解析 `bs-unzip <zip> <dest> [--strip N] [限额选项]`，同时保留旧参数顺序兼容性。
///
/// 背景/约束：安装器目前只传两个位置参数和 `--strip 1`，因此所有新选项均可选且默认值来自
/// [`Limits::default`]。选项可出现在位置参数前后；数值按十进制解析，`--max-files` 为非负整数，
/// 两个字节选项为 `u64`。`--max-entry`/`--max-total` 是对应 `-bytes` 选项的简写。
/// 参数：`args` 为不包含程序名的参数迭代器，通常由 `std::env::args().skip(1)` 得到。
/// 返回值：参数完整且合法时返回 [`Cli`]；缺少位置参数、未知选项、缺值或数字非法时返回中文错误字符串。
/// 异常/失败行为：不访问文件系统、不创建目录；任何解析错误都在解包前返回。`--help` 也作为错误返回，
/// 由 `main` 统一打印用法和退出码 2，避免把帮助请求误认为归档路径。
/// 示例：`let cli = parse_cli(["a.zip".into(), "out".into(), "--strip".into(), "1".into()]).unwrap();`
fn parse_cli<I>(args: I) -> Result<Cli, String>
where
    I: IntoIterator<Item = String>,
{
    let mut positional = Vec::new();
    let mut strip = 0usize;
    let mut limits = Limits::default();
    let mut arguments = args.into_iter();
    while let Some(arg) = arguments.next() {
        match arg.as_str() {
            "--strip" => {
                let value = arguments
                    .next()
                    .ok_or_else(|| "--strip 需要一个非负整数".to_string())?;
                strip = value
                    .parse::<usize>()
                    .map_err(|_| format!("--strip 需要非负整数，收到 {value:?}"))?;
            }
            "--max-files" => {
                let value = arguments
                    .next()
                    .ok_or_else(|| "--max-files 需要一个非负整数".to_string())?;
                limits.max_files = value
                    .parse::<usize>()
                    .map_err(|_| format!("--max-files 需要非负整数，收到 {value:?}"))?;
            }
            "--max-entry-bytes" | "--max-entry" => {
                let option = arg.clone();
                let value = arguments
                    .next()
                    .ok_or_else(|| format!("{option} 需要一个字节数"))?;
                limits.max_entry_bytes = value
                    .parse::<u64>()
                    .map_err(|_| format!("{option} 需要 u64 字节数，收到 {value:?}"))?;
            }
            "--max-total-bytes" | "--max-total" => {
                let option = arg.clone();
                let value = arguments
                    .next()
                    .ok_or_else(|| format!("{option} 需要一个字节数"))?;
                limits.max_total_bytes = value
                    .parse::<u64>()
                    .map_err(|_| format!("{option} 需要 u64 字节数，收到 {value:?}"))?;
            }
            "--help" | "-h" => return Err("HELP".to_string()),
            _ if arg.starts_with('-') => return Err(format!("未知选项 {arg:?}")),
            _ => positional.push(arg),
        }
    }
    if positional.len() != 2 {
        return Err("需要两个位置参数：<zip> <dest>".to_string());
    }
    Ok(Cli {
        zip_path: PathBuf::from(&positional[0]),
        dest: PathBuf::from(&positional[1]),
        strip,
        limits,
    })
}

/// A path Windows accepts at any length. Elsewhere, the absolute path.
fn long_path(destination: &Path) -> io::Result<PathBuf> {
    let absolute_destination = std::path::absolute(destination)?;
    if !cfg!(windows) {
        return Ok(absolute_destination);
    }
    let path_text = absolute_destination.to_string_lossy();
    Ok(PathBuf::from(if path_text.starts_with(r"\\?\") {
        path_text.into_owned()
    } else if let Some(unc_path) = path_text.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{unc_path}")
    } else {
        format!(r"\\?\{path_text}")
    }))
}

/// 检查一个已存在的解压目录是否为链接或 Windows reparse point。
///
/// 用途：阻止归档内合法的 `models/...` 路径经由目标树中预先存在的 symlink、junction 或其他
/// reparse point 写到目标目录之外。只检查路径自身的元数据，不跟随最后一级链接。
///
/// 背景/约束：Windows 的 junction 不一定表现为 Unix `file_type().is_symlink()`，因此额外读取
/// `FILE_ATTRIBUTE_REPARSE_POINT`。普通目录和普通文件均通过；不存在的路径由调用方创建后复核。
///
/// 参数：`path` 为待检查目录，可使用 `\\?\` 长路径前缀。
/// 返回值：目录存在且不是链接/reparse point 时为 `Ok(true)`；不存在时为 `Ok(false)`。
/// 异常：元数据读取失败或目标是链接时返回 `Err`，调用方按普通条目失败处理，绝不继续写入。
/// 示例：`assert!(safe_existing_dir(Path::new("out/models")).unwrap());`
fn safe_existing_dir(path: &Path) -> io::Result<bool> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Err(io::Error::other(format!(
            "refusing symbolic link directory: {}",
            path.display()
        )));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::other(format!(
                "refusing reparse-point directory: {}",
                path.display()
            )));
        }
    }
    if !file_type.is_dir() {
        return Err(io::Error::other(format!(
            "path exists and is not a directory: {}",
            path.display()
        )));
    }
    Ok(true)
}

/// 从目标根开始逐级创建并校验目录，拒绝既有链接或 junction。
///
/// 用途：替代直接 `create_dir_all(target)`，覆盖目标根本身以及归档条目新增的每一级父目录。
/// 背景/约束：先检查已有组件，再创建缺失组件，创建后再次用不跟随链接的元数据确认。该检查可阻断
/// 常规预放置链接攻击，但不能替代防恶意并发替换目录所需的操作系统级 `openat/O_NOFOLLOW` 句柄；
/// 安装器运行期间不应由不受信任用户并发修改安装目录。
///
/// 参数：`root` 为已经转换为长路径的目标根；`target` 为需要确保存在的目录或文件父目录。
/// 返回值：成功时 `Ok(())`；路径无法相对 root 解析、遇到链接/reparse point 或创建失败时返回 Err。
/// 异常：不删除任何已有目录或文件；错误由上层计入失败条目或致命 I/O。
/// 示例：`ensure_safe_dirs(Path::new(r"\\?\C:\models"), Path::new(r"\\?\C:\models\gh\src"))?;`
fn ensure_safe_dirs(root: &Path, target: &Path) -> io::Result<()> {
    let relative = target.strip_prefix(root).map_err(|_| {
        io::Error::other(format!(
            "target {} is outside extraction root {}",
            target.display(),
            root.display()
        ))
    })?;
    if safe_existing_dir(root)? == false {
        fs::create_dir(root)?;
        if safe_existing_dir(root)? != true {
            return Err(io::Error::other("extraction root is not a safe directory"));
        }
    }
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err(io::Error::other("non-normal path component"));
        };
        current.push(part);
        if !safe_existing_dir(&current)? {
            match fs::create_dir(&current) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            if !safe_existing_dir(&current)? {
                return Err(io::Error::other(format!(
                    "created path is not a safe directory: {}",
                    current.display()
                )));
            }
        }
    }
    Ok(())
}

/// Names can hold anything; the setup's log window gets plain ASCII.
fn printable(name: &str) -> String {
    name.chars()
        .map(|character| {
            if character.is_ascii() && !character.is_ascii_control() {
                character.to_string()
            } else {
                character.escape_unicode().to_string()
            }
        })
        .collect()
}

/// 将一个 ZIP 文件条目复制到同目录临时文件，校验实际字节数后再原子改名为目标文件。
///
/// 背景/约束：`entry.size()` 来自归档声明，可能被伪造，因此不能只依赖它。读取上限取单文件额度与总大小
/// 剩余额度的较小值再加 1；一旦复制超过任一额度，返回 [`UnpackError::Limit`] 并删除临时文件。直接写目标
/// 会在 CRC 错误或超限时留下半截文件，所以目标路径在完整复制和 ZIP 校验成功前不会被创建。若目标已存在，
/// 最后的改名按平台语义覆盖旧文件，保持安装器更新模型库的旧行为。
/// 参数：`entry` 为当前 ZIP 条目读取器；`target` 为已经通过路径检查的最终文件路径；`declared` 为中央目录
/// 声明的解压大小，用于识别“声明偏小”的伪造；`entry_limit` 为单文件最大实际字节数；`remaining_total`
/// 为总大小额度中尚未提交的字节数；`serial` 用于生成同目录唯一临时名。
/// 返回值：成功返回实际复制的字节数 `n`，且 `n <= declared`、`n <= entry_limit`、`n <= remaining_total`；
/// 失败返回 [`UnpackError::Io`] 或 [`UnpackError::Limit`]。
/// 异常/失败行为：创建、写入、校验或改名失败时删除本次临时文件，不留下 `.bs-unzip-*.part`；若改名已成功，
/// 之后不再有可失败步骤。临时文件创建使用 `create_new`，避免覆盖其他进程的临时文件。
/// 示例：`let n = write_file(&mut entry, &target, 4_096, 1_000, 5_000, 0)?;`
fn write_file<R: io::Read>(
    entry: &mut R,
    target: &Path,
    declared: u64,
    entry_limit: u64,
    remaining_total: u64,
    serial: u64,
) -> Result<u64, UnpackError> {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let temp = parent.join(format!(".bs-unzip-{}-{serial}.part", std::process::id()));
    let result = (|| -> Result<u64, UnpackError> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        let mut written_bytes = 0u64;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let bytes_read = match entry.read(&mut buffer) {
                Ok(0) => break,
                Ok(bytes_read) => bytes_read,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                // zip 9 的 Crc32Reader 会在输出超过中央目录声明时提前报错。这是大小声明与实际内容
                // 不一致，而不是普通 CRC 失败；沿用旧版“actual content exceeds declared size”的致命
                // 限额语义，防止伪造声明绕过总额检查。
                Err(error)
                    if error.kind() == io::ErrorKind::InvalidData
                        && error
                            .to_string()
                            .contains("larger than its declared uncompressed size") =>
                {
                    return Err(UnpackError::Limit(format!(
                        "actual content exceeds declared size {declared} bytes: {error}"
                    )));
                }
                Err(error) => return Err(UnpackError::Io(error)),
            };
            let next_written_bytes = written_bytes
                .checked_add(bytes_read as u64)
                .ok_or_else(|| UnpackError::Limit("actual entry size overflows u64".into()))?;
            // 在写这一块之前检查，超限文件不会继续落盘；已写部分仅存在于本次临时文件。
            if next_written_bytes > entry_limit {
                return Err(UnpackError::Limit(format!(
                    "single file exceeds {entry_limit} bytes"
                )));
            }
            if next_written_bytes > remaining_total {
                return Err(UnpackError::Limit(format!(
                    "total expanded size exceeds the remaining {remaining_total} bytes"
                )));
            }
            if next_written_bytes > declared {
                return Err(UnpackError::Limit(format!(
                    "actual content exceeds declared size {declared} bytes"
                )));
            }
            file.write_all(&buffer[..bytes_read])?;
            written_bytes = next_written_bytes;
        }
        if written_bytes != declared {
            return Err(UnpackError::Limit(format!(
                "actual size {written_bytes} differs from declared size {declared}"
            )));
        }
        // `io::copy` 通常以 Read 返回 0 结束，但 zip 的 CRC 校验可能在下一次 read 的 EOF 路径才报告错误；
        // 再读一个字节，确保坏 CRC 在临时文件改名前暴露。
        let mut crc_probe = [0u8; 1];
        loop {
            match entry.read(&mut crc_probe) {
                Ok(0) => break,
                Ok(_) => {
                    return Err(UnpackError::Limit(format!(
                        "actual content exceeds the declared {written_bytes} bytes"
                    )));
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error)
                    if error.kind() == io::ErrorKind::InvalidData
                        && error
                            .to_string()
                            .contains("larger than its declared uncompressed size") =>
                {
                    return Err(UnpackError::Limit(format!(
                        "actual content exceeds the declared {written_bytes} bytes: {error}"
                    )));
                }
                Err(error) => return Err(UnpackError::Io(error)),
            }
        }
        file.flush()?;
        drop(file);
        fs::rename(&temp, target)?;
        Ok(written_bytes)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// 使用默认资源额度解包 ZIP，保留原内部调用签名。
///
/// 背景/约束：旧测试和潜在 Rust 调用方使用四个参数；此函数只是 [`unpack_with_limits`] 的薄包装，
/// 默认额度与 CLI 一致。安装器实际通过 `main` 调用可配置版本。
/// 参数：`zip_path` 为输入 ZIP；`dest` 为目标目录；`strip` 为跳过的路径组件数；`log` 接收进度和失败名称。
/// 返回值：成功时返回 [`Summary`]；归档无法读取或达到资源额度时返回 `io::Error`，限额错误文本以
/// `resource limit` 标明。
/// 异常/失败行为：路径、CRC 和普通 I/O 失败按条目计数；超过默认文件数或字节额度时返回致命错误。
/// 示例：`let summary = unpack(Path::new("a.zip"), Path::new("out"), 1, |line| println!("{line}"))?;`
#[allow(dead_code)] // documented compatibility wrapper for callers and focused tests; main uses unpack_with_limits
fn unpack(
    zip_path: &Path,
    dest: &Path,
    strip: usize,
    log: impl FnMut(String),
) -> io::Result<Summary> {
    match unpack_with_limits(zip_path, dest, strip, Limits::default(), log) {
        Ok(summary) => Ok(summary),
        Err(UnpackError::Io(error)) => Err(error),
        Err(UnpackError::Limit(message)) => {
            Err(io::Error::other(format!("resource limit: {message}")))
        }
    }
}

/// 解包 ZIP，并对路径、文件数、单条目声明/实际大小及累计展开字节执行限制。
///
/// 背景/约束：`enclosed_name` 拒绝绝对路径和 `..` 穿越，且检查发生在 `--strip` 之前；目录条目只创建目录，
/// 不计内容字节数，但与普通文件一样计入 `max_files` 总条目数。每个普通文件先检查 `entry.size()` 和累计声明值，再由 [`write_file`] 检查实际复制值；
/// 所有输出父目录经 [`ensure_safe_dirs`] 逐级检查，拒绝既有链接和 Windows reparse point；
/// 只有完整成功的文件才计入 [`Summary`] 和总字节。普通单条目错误（坏 CRC、非法路径等）仍计数并继续，
/// 资源超限返回致命 [`UnpackError::Limit`] 并立即停止，避免继续写满磁盘。
/// 参数：`zip_path` 为输入归档路径；`dest` 为目标目录；`strip` 为跳过的路径组件数；`limits` 为本轮额度；
/// `log` 接收失败条目和每 10% 进度文本。
/// 返回值：归档可打开并处理到结束时返回 [`Summary`]，其中 `files` 为成功写出的文件数、`failed` 为普通
/// 条目失败数；ZIP 无法打开、目标目录无法创建或发生致命 I/O/限额错误时返回 [`UnpackError`]。
/// 异常/失败行为：当前失败的临时目标会被删除；之前已成功提交的文件保留。超限后不再处理后续条目，
/// 调用方应以退出码 2 报告；单个坏文件仍按旧行为返回 `Ok(Summary { failed: >0 })`。
/// 示例：`let s = unpack_with_limits(Path::new("a.zip"), Path::new("out"), 1, Limits::default(), |_| {})?;`
fn unpack_with_limits(
    zip_path: &Path,
    dest: &Path,
    strip: usize,
    limits: Limits,
    mut log: impl FnMut(String),
) -> Result<Summary, UnpackError> {
    let mut archive = zip::ZipArchive::new(fs::File::open(zip_path)?).map_err(io::Error::other)?;
    let root = long_path(dest)?;
    // 根目录也可能是既有 junction；先检查，不能直接 create_dir_all 后就向其中写文件。
    ensure_safe_dirs(&root, &root)?;
    let total = archive.len();
    let mut summary = Summary::default();
    // 已接受条目的声明大小先占用总额度；实际值还会在 write_file 中再次检查。
    let mut total_bytes = 0u64;
    let mut file_entries = 0usize;
    let mut serial = 0u64;
    let mut made_dir: Option<PathBuf> = None;
    let mut next_percent = 10;
    for i in 0..total {
        let mut entry = match archive.by_index(i) {
            Ok(entry) => entry,
            Err(e) => {
                summary.failed += 1;
                if summary.failed <= MAX_PRINTED {
                    log(format!("FAILED entry {i}: {e}"));
                }
                continue;
            }
        };
        // by_index 成功即视为一个条目；即使随后 name() 或路径校验失败，也必须占用条目额度，
        // 否则可用大量坏名称条目绕过 max_files。
        file_entries = file_entries
            .checked_add(1)
            .ok_or_else(|| UnpackError::Limit("entry count overflows usize".into()))?;
        if file_entries > limits.max_files {
            return Err(UnpackError::Limit(format!(
                "entry count exceeds {}",
                limits.max_files
            )));
        }
        // zip 9 的 name() 会校验 UTF-8/名称结构并返回 Result。坏名称不能用于路径或日志伪造：
        // 按普通条目失败计数并继续，资源超限仍由后续统一路径处理。
        let name = match entry.name() {
            Ok(name) => name.to_string(),
            Err(e) => {
                summary.failed += 1;
                if summary.failed <= MAX_PRINTED {
                    log(format!("FAILED entry {i}: invalid archive name: {e}"));
                }
                continue;
            }
        };
        let declared = entry.size();
        let result = (|| -> Result<bool, UnpackError> {
            // enclosed_name refuses absolute paths and any name that climbs out with ".."
            let rel = entry
                .enclosed_name()
                .ok_or_else(|| io::Error::other("unsafe path"))?;
            // 即使调用方使用 --strip，也必须在跳过组件之前拒绝路径穿越；否则被跳过的 ".." 可能绕过检查。
            if rel
                .components()
                .any(|part| !matches!(part, std::path::Component::Normal(_)))
            {
                return Err(io::Error::other("unsafe path component").into());
            }
            let mut target = root.clone();
            let mut parts = 0;
            for part in rel.components().skip(strip) {
                target.push(part);
                parts += 1;
            }
            if parts == 0 {
                return Ok(false);
            }
            if entry.is_dir() {
                ensure_safe_dirs(&root, &target)?;
                return Ok(false);
            }
            // 模型库只应包含普通文件。Unix symlink mode 即使名字不穿越，也不能被当普通内容写出：
            // 当前实现不创建链接，但明确拒绝可避免把链接目标文本误当模型或在将来引入链接行为。
            if let Some(mode) = entry.unix_mode() {
                if mode & 0o170_000 == 0o120_000 {
                    return Err(io::Error::other("symbolic link entries are not allowed").into());
                }
            }
            if declared > limits.max_entry_bytes {
                return Err(UnpackError::Limit(format!(
                    "declared size {declared} exceeds per-file limit {} bytes",
                    limits.max_entry_bytes
                )));
            }
            let next_total = total_bytes
                .checked_add(declared)
                .ok_or_else(|| UnpackError::Limit("total expanded size overflows u64".into()))?;
            if next_total > limits.max_total_bytes {
                return Err(UnpackError::Limit(format!(
                    "declared total would exceed {} bytes",
                    limits.max_total_bytes
                )));
            }
            // 声明额度在实际读取前占用；若随后 CRC/IO 失败，该条目仍计入本轮已处理总量，不允许重试绕过。
            let total_before = total_bytes;
            total_bytes = next_total;
            let parent = target.parent().map(Path::to_path_buf);
            if parent != made_dir {
                if let Some(p) = &parent {
                    ensure_safe_dirs(&root, p)?;
                }
                made_dir = parent;
            }
            serial = serial.wrapping_add(1);
            let actual = write_file(
                &mut entry,
                &target,
                declared,
                limits.max_entry_bytes,
                limits.max_total_bytes.saturating_sub(total_before),
                serial,
            )
            .map_err(|e| match e {
                UnpackError::Limit(message) => UnpackError::Limit(format!("{name}: {message}")),
                other => other,
            })?;
            // 声明总额已在上面计入；actual == declared，因此这里无需再次累加，也不会重复计算同一文件。
            debug_assert_eq!(actual, declared);
            Ok(true)
        })();
        match result {
            Ok(true) => summary.files += 1,
            Ok(false) => {}
            Err(UnpackError::Limit(message)) => return Err(UnpackError::Limit(message)),
            Err(UnpackError::Io(e)) => {
                summary.failed += 1;
                if summary.failed <= MAX_PRINTED {
                    log(format!("FAILED {}: {e}", printable(&name)));
                }
            }
        }
        if total > 0 && (i + 1) * 100 / total >= next_percent {
            log(format!("Unpacked {next_percent} %"));
            next_percent += 10;
        }
    }
    Ok(summary)
}

/// 程序入口：解析参数、执行解包并把真实失败类别映射为退出码。
///
/// 背景/约束：保持 `bs-unzip <zip> <dest> [--strip N]` 的旧调用和“普通条目失败退出 1”的安装器契约；
/// 参数错误、ZIP 无法读取及资源超限退出 2。成功和失败计数输出到 stdout，供 NSIS 日志显示。
/// 参数：无显式参数；实际从 `std::env::args()` 读取，程序名会被跳过。
/// 返回值：[`ExitCode::SUCCESS`] 表示全部成功；1 表示存在普通条目失败；2 表示用法、归档读取或致命限额错误。
/// 异常/失败行为：参数解析失败时打印用法并退出 2；致命限额错误打印 `LIMIT` 后退出 2，不把超限伪装成
/// 可继续的单条目失败；底层 I/O 错误打印归档路径和错误后退出 2。
/// 示例：命令行执行 `bs-unzip models.zip "$INSTDIR" --strip 1 --max-total-bytes 12884901888`。
fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cli = match parse_cli(args) {
        Ok(cli) => cli,
        Err(message) => {
            println!("{message}");
            println!(
                "usage: bs-unzip <zip> <dest> [--strip N] [--max-entry-bytes N] [--max-total-bytes N] [--max-files N]"
            );
            println!("defaults: entry=2147483648 bytes, total=12884901888 bytes, files=500000");
            return ExitCode::from(2);
        }
    };
    match unpack_with_limits(&cli.zip_path, &cli.dest, cli.strip, cli.limits, |line| {
        println!("{line}")
    }) {
        Ok(s) if s.failed == 0 => {
            println!("Unpacked {} files", s.files);
            ExitCode::SUCCESS
        }
        Ok(s) => {
            println!("Unpacked {} files, {} failed", s.files, s.failed);
            ExitCode::from(1)
        }
        Err(UnpackError::Limit(e)) => {
            println!("Extraction stopped at a resource limit: {e}");
            ExitCode::from(2)
        }
        Err(UnpackError::Io(e)) => {
            println!(
                "Can't read {}: {e}",
                printable(&cli.zip_path.to_string_lossy())
            );
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    /// 在系统临时目录创建本次测试独占的新目录。
    ///
    /// 背景/约束：测试只允许清理自己创建的临时目录，因此名称包含进程 ID 和进程内递增序号，创建前不删除
    /// 任何可能同名的既有目录；各测试末尾只对这个返回目录执行递归删除。
    /// 参数：`name` 为测试名称片段，仅用于让人识别目录来源。
    /// 返回值：已创建且可写的临时目录路径。
    /// 异常/失败行为：目录创建失败时 panic，使对应测试立即失败；不会触碰用户文档或其它测试目录。
    /// 示例：`let dir = scratch("limits");`
    fn scratch(name: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let serial = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("bs-unzip-{name}-{}-{serial}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 删除由 [`scratch`] 创建的本次测试目录。
    ///
    /// 背景/约束：只接收测试自己的临时路径，调用前不应传入用户目录或归档目标之外的路径；Windows 上通过
    /// `\\?\` 长路径形式删除，避免深层目录清理失败。
    /// 参数：`dir` 为 [`scratch`] 返回的目录。
    /// 返回值：无；删除成功后目录不再存在。
    /// 异常/失败行为：删除失败时 panic，防止把清理失败静默当成测试通过。
    /// 示例：`cleanup(&dir);`
    fn cleanup(dir: &Path) {
        let path = long_path(dir).unwrap();
        let mut last = None;
        for _ in 0..20 {
            match fs::remove_dir_all(&path) {
                Ok(()) => return,
                Err(error) => {
                    last = Some(error);
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
            }
        }
        panic!("cannot clean own test directory {dir:?}: {}", last.unwrap());
    }

    /// 按给定名称和内容创建测试 ZIP。
    ///
    /// 背景/约束：测试需要真实中央目录、deflate 数据和 CRC，而不是只调用路径校验函数；该辅助函数只写
    /// 调用方自己的临时归档，不执行归档中的任何内容。
    /// 参数：`path` 为待创建的 ZIP 路径；`entries` 为 `(归档内名称, 原始内容)` 列表。
    /// 返回值：无；文件完成写入并关闭后返回。
    /// 异常/失败行为：创建、写入或 finish 失败时 panic，使测试明确失败。
    /// 示例：`make_zip(&dir.join("a.zip"), &[("a.txt", b"a")]);`
    fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut w = zip::ZipWriter::new(fs::File::create(path).unwrap());
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            w.start_file(*name, options).unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap();
    }

    /// 验证 tar 在 Western Windows 上可能跳过的 Unicode 文件名仍按 ZIP 原名写出。
    /// 背景/约束：模型库包含中文、西里尔文、韩文及 µ/TM 字符，不能经系统 ANSI 代码页转换而损坏。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：只创建并清理本测试的临时目录。
    /// 示例：`models/模型/b.lib` 应按原始 UTF-8 名称出现在解包目录。
    #[test]
    fn names_tar_skips_are_written_with_their_own_names() {
        let dir = scratch("unicode");
        let zip_path = dir.join("a.zip");
        // the shipped zip's cases: Cyrillic and Hangul (tar skips them on Western Windows), Chinese, the micro sign, TM
        let names = [
            "models/стекло/ext-utf8-c.cir",
            "models/어댑터/a.txt",
            "models/模型/b.lib",
            "models/10µH.lib",
            "models/CoolMOS™.lib",
        ];
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (*n, n.as_bytes())).collect();
        make_zip(&zip_path, &entries);
        let out = dir.join("out");
        let s = unpack(&zip_path, &out, 0, |_| {}).unwrap();
        assert_eq!(
            s,
            Summary {
                files: names.len(),
                failed: 0
            }
        );
        for n in names {
            assert_eq!(fs::read(out.join(n)).unwrap(), n.as_bytes(), "{n}");
        }
        cleanup(&dir);
    }

    /// 验证超过普通 MAX_PATH 的深层路径可通过 `\\?\` 前缀写出。
    /// 背景/约束：模型库存在深层目录，不能因 Windows 260 字符限制静默漏装。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：仅在系统临时目录创建长路径并清理。
    /// 示例：多层 `a*40` 目录中的文件应成功读回。
    #[test]
    fn paths_over_the_windows_limit_are_written() {
        let dir = scratch("long");
        let zip_path = dir.join("a.zip");
        let deep = format!(
            "models/{}/deep.lib",
            ["a-rather-long-vendor-folder-name"; 12].join("/")
        );
        assert!(deep.len() > 300);
        make_zip(&zip_path, &[(&deep, b"data")]);
        let out = dir.join("out");
        assert_eq!(
            unpack(&zip_path, &out, 0, |_| {}).unwrap(),
            Summary {
                files: 1,
                failed: 0
            }
        );
        let target = long_path(&out)
            .unwrap()
            .join(deep.replace('/', std::path::MAIN_SEPARATOR_STR));
        assert_eq!(fs::read(target).unwrap(), b"data");
        cleanup(&dir);
    }

    /// 验证 `--strip 1` 只跳过首个目录组件且保留其余相对路径。
    /// 背景/约束：安装器用它去掉模型库归档顶层目录，旧 CLI 必须兼容。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：测试失败时可能保留自身临时目录供诊断。
    /// 示例：`models/a.txt` 解包到目标根下的 `a.txt`。
    #[test]
    fn strip_drops_the_top_folder() {
        let dir = scratch("strip");
        let zip_path = dir.join("a.zip");
        make_zip(&zip_path, &[("models/catalog/categories.json", b"{}")]);
        let out = dir.join("out");
        assert_eq!(
            unpack(&zip_path, &out, 1, |_| {}).unwrap(),
            Summary {
                files: 1,
                failed: 0
            }
        );
        assert!(out.join("catalog").join("categories.json").is_file());
        assert!(!out.join("models").exists());
        cleanup(&dir);
    }

    /// 验证 `../` 路径穿越被计为失败且不会写到目标目录外。
    /// 背景/约束：检查必须发生在 `--strip` 之前，不能通过跳过首个组件规避。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：恶意条目按普通失败计数，其他文件继续。
    /// 示例：`../escape.txt` 不应在测试目标的父目录出现。
    #[test]
    fn a_name_climbing_out_is_counted_and_nothing_lands_outside() {
        let dir = scratch("slip");
        let zip_path = dir.join("a.zip");
        make_zip(
            &zip_path,
            &[("../escaped.txt", b"bad"), ("models/ok.txt", b"ok")],
        );
        let out = dir.join("out");
        let mut lines = Vec::new();
        let s = unpack(&zip_path, &out, 0, |l| lines.push(l)).unwrap();
        assert_eq!(
            s,
            Summary {
                files: 1,
                failed: 1
            }
        );
        assert!(
            lines
                .iter()
                .any(|l| l.contains("FAILED") && l.contains("escaped.txt"))
        );
        assert!(!dir.join("escaped.txt").exists());
        cleanup(&dir);
    }

    /// 验证 CRC 损坏条目按普通失败计数、后续好文件仍解包且损坏文件不留在最终路径。
    /// 背景/约束：完整 CRC 验证必须在临时文件改名前完成，避免安装半截模型。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：损坏读取返回 I/O 错误并删除当前临时文件。
    /// 示例：4000 个伪随机块中翻转一个字节后应得到 `failed == 1`。
    #[test]
    fn a_corrupt_file_counts_as_failed_and_leaves_nothing_behind() {
        let dir = scratch("crc");
        let zip_path = dir.join("a.zip");
        let good: Vec<u8> = (0..4000u32)
            .flat_map(|i| i.wrapping_mul(2654435761).to_le_bytes())
            .collect();
        let mut w = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
        let stored =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        w.start_file("models/bad.lib", stored).unwrap();
        w.write_all(&good).unwrap();
        w.start_file("models/after.lib", stored).unwrap();
        w.write_all(b"after").unwrap();
        w.finish().unwrap();
        // flip one byte of the stored data of the first file
        let mut bytes = fs::read(&zip_path).unwrap();
        let at = bytes
            .windows(good.len().min(64))
            .position(|x| x == &good[..good.len().min(64)])
            .unwrap()
            + 100;
        bytes[at] ^= 0xff;
        fs::write(&zip_path, bytes).unwrap();
        let out = dir.join("out");
        let s = unpack(&zip_path, &out, 0, |_| {}).unwrap();
        assert_eq!(
            s,
            Summary {
                files: 1,
                failed: 1
            }
        );
        assert!(!out.join("models").join("bad.lib").exists());
        assert_eq!(
            fs::read(out.join("models").join("after.lib")).unwrap(),
            b"after"
        );
        cleanup(&dir);
    }

    /// 验证非 ZIP 输入返回致命错误而不是成功计数。
    /// 背景/约束：安装器需要区分归档不可读与个别条目失败。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：`unpack` 返回 `io::Error`，不创建目标文件。
    /// 示例：写入 `not a zip` 后调用应失败。
    #[test]
    fn a_file_that_is_no_zip_is_an_error() {
        let dir = scratch("nozip");
        let zip_path = dir.join("a.zip");
        fs::write(&zip_path, b"not a zip").unwrap();
        assert!(unpack(&zip_path, &dir.join("out"), 0, |_| {}).is_err());
        cleanup(&dir);
    }

    /// 验证旧位置参数/`--strip` 与新增限额选项可混合解析，非法数字被拒绝。
    /// 背景/约束：NSIS 的旧调用不能因新增参数而改变默认行为。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：解析失败不访问文件系统。
    /// 示例：`--max-total 20 out` 与位置参数可任意排列。
    #[test]
    fn cli_keeps_strip_and_accepts_resource_limits() {
        let old = parse_cli(["a.zip".into(), "out".into(), "--strip".into(), "1".into()]).unwrap();
        assert_eq!(old.zip_path, PathBuf::from("a.zip"));
        assert_eq!(old.dest, PathBuf::from("out"));
        assert_eq!(old.strip, 1);
        assert_eq!(old.limits, Limits::default());
        let newer = parse_cli([
            "--max-entry-bytes".into(),
            "10".into(),
            "a.zip".into(),
            "--max-total".into(),
            "20".into(),
            "out".into(),
            "--max-files".into(),
            "2".into(),
        ])
        .unwrap();
        assert_eq!(
            newer.limits,
            Limits {
                max_entry_bytes: 10,
                max_total_bytes: 20,
                max_files: 2
            }
        );
        assert!(parse_cli(["a.zip".into()]).is_err());
        assert!(
            parse_cli([
                "a.zip".into(),
                "out".into(),
                "--max-files".into(),
                "-1".into()
            ])
            .is_err()
        );
        assert!(parse_cli(["a.zip".into(), "out".into(), "--unknown".into(), "1".into()]).is_err());
    }

    /// 验证声明大小超过单文件额度时在创建最终文件前致命停止。
    /// 背景/约束：超限后不再处理后续条目，且目标和临时文件均不得留下。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：返回 `UnpackError::Limit`。
    /// 示例：4096 字节条目配上 1024 字节限制应触发 `per-file limit`。
    #[test]
    fn a_declared_oversize_entry_stops_before_its_target_file_exists() {
        let dir = scratch("entry-limit");
        let zip_path = dir.join("a.zip");
        make_zip(
            &zip_path,
            &[
                ("models/big.bin", &vec![7u8; 4096]),
                ("models/after.txt", b"after"),
            ],
        );
        let limits = Limits {
            max_entry_bytes: 1024,
            max_total_bytes: 1 << 20,
            max_files: 10,
        };
        let error = unpack_with_limits(&zip_path, &dir.join("out"), 0, limits, |_| {}).unwrap_err();
        let message = match error {
            UnpackError::Limit(message) => message,
            other => panic!("expected limit, got {other:?}"),
        };
        assert!(message.contains("per-file limit"), "{message}");
        assert!(!dir.join("out/models/big.bin").exists());
        assert!(
            !dir.join("out/models/after.txt").exists(),
            "a fatal limit stops later entries"
        );
        assert!(!dir.join("out/models").join(".bs-unzip-").exists());
        cleanup(&dir);
    }

    /// 分别验证累计总大小和总条目数上限。
    /// 背景/约束：前两个合法条目可提交，触发第三个限额时立即停止且第三个文件不存在。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：两次独立解包使用不同输出目录并最终清理。
    /// 示例：总大小 9 字节或条目数 2 时，第三个 4 字节/第三个文件会被拒绝。
    #[test]
    fn total_size_and_file_count_are_enforced() {
        let dir = scratch("total-files");
        let zip_path = dir.join("a.zip");
        make_zip(
            &zip_path,
            &[("a.txt", b"aaaa"), ("b.txt", b"bbbb"), ("c.txt", b"cccc")],
        );
        let total = Limits {
            max_entry_bytes: 100,
            max_total_bytes: 9,
            max_files: 10,
        };
        let error =
            unpack_with_limits(&zip_path, &dir.join("total-out"), 0, total, |_| {}).unwrap_err();
        assert!(matches!(error, UnpackError::Limit(_)));
        assert!(dir.join("total-out/a.txt").is_file());
        assert!(dir.join("total-out/b.txt").is_file());
        assert!(!dir.join("total-out/c.txt").exists());

        let count = Limits {
            max_entry_bytes: 100,
            max_total_bytes: 100,
            max_files: 2,
        };
        let error =
            unpack_with_limits(&zip_path, &dir.join("count-out"), 0, count, |_| {}).unwrap_err();
        assert!(matches!(error, UnpackError::Limit(_)));
        assert!(dir.join("count-out/a.txt").is_file());
        assert!(dir.join("count-out/b.txt").is_file());
        assert!(!dir.join("count-out/c.txt").exists());
        cleanup(&dir);
    }

    /// 空目录也占用条目额度，防止大量零字节目录绕过 max_files。
    ///
    /// 背景/约束：ZIP 目录条目的 declared size 为 0，旧实现只统计普通文件，可被目录洪泛消耗文件系统元数据。
    /// 参数：无；构造两个目录和一个文件，max_files=2。
    /// 返回值：无；预期第三个条目触发 Limit，且第三个目录未创建。
    /// 异常/失败行为：只在测试自己的临时目录中创建 ZIP 和输出，结束后清理。
    /// 示例：`empty-a/`、`empty-b/` 后出现 `later.txt` 时在第三个条目停止。
    #[test]
    fn directory_entries_count_toward_the_entry_limit() {
        let dir = scratch("directory-count");
        let zip_path = dir.join("dirs.zip");
        let mut w = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
        let options = SimpleFileOptions::default();
        w.add_directory("empty-a/", options).unwrap();
        w.add_directory("empty-b/", options).unwrap();
        w.start_file("later.txt", options).unwrap();
        w.write_all(b"later").unwrap();
        w.finish().unwrap();
        let limits = Limits { max_entry_bytes: 100, max_total_bytes: 100, max_files: 2 };
        let error = unpack_with_limits(&zip_path, &dir.join("out"), 0, limits, |_| {}).unwrap_err();
        assert!(matches!(error, UnpackError::Limit(_)));
        assert!(dir.join("out/empty-a").is_dir());
        assert!(dir.join("out/empty-b").is_dir());
        assert!(!dir.join("out/later.txt").exists());
        cleanup(&dir);
    }

    /// 验证中央目录声明大小被改小后，实际复制仍不能绕过单条目和总额限制。
    /// 背景/约束：测试直接修改中央目录的解压大小字段，构造“声明 1 字节、实际 8192 字节”的伪造归档。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：返回 Limit，删除临时文件并保持最终目标不存在。
    /// 示例：`actual content exceeds declared size` 或大小不一致错误均证明双重检查生效。
    #[test]
    fn a_central_directory_size_lie_cannot_hide_actual_bytes() {
        let dir = scratch("size-lie");
        let zip_path = dir.join("a.zip");
        let data = vec![9u8; 8192];
        make_zip(&zip_path, &[("models/liar.bin", &data)]);
        // 中央目录文件记录：签名 4 + 版本等固定字段；解压大小位于记录起点 +24。
        let mut bytes = fs::read(&zip_path).unwrap();
        let eocd = bytes.len() - 22;
        let cd_offset =
            u32::from_le_bytes(bytes[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
        assert_eq!(&bytes[cd_offset..cd_offset + 4], b"PK\x01\x02");
        bytes[cd_offset + 24..cd_offset + 28].copy_from_slice(&1u32.to_le_bytes());
        fs::write(&zip_path, bytes).unwrap();
        let limits = Limits {
            max_entry_bytes: 1 << 20,
            max_total_bytes: 1 << 20,
            max_files: 10,
        };
        let error = unpack_with_limits(&zip_path, &dir.join("out"), 0, limits, |_| {}).unwrap_err();
        let message = match error {
            UnpackError::Limit(message) => message,
            other => panic!("expected limit, got {other:?}"),
        };
        assert!(message.contains("declared size"), "{message}");
        assert!(!dir.join("out/models/liar.bin").exists());
        assert_eq!(
            fs::read_dir(dir.join("out/models")).unwrap().count(),
            0,
            "temporary file removed"
        );
        cleanup(&dir);
    }

    /// 验证路径穿越和 Unix symlink mode 条目都不会写出目标目录或创建链接。
    /// 背景/约束：测试手工把中央目录标记为 Unix symlink，避免依赖 ZIP writer 对高权限位的屏蔽。
    /// 参数：无。返回值：无，断言失败即 panic。异常/失败行为：两个危险条目均计失败，普通安全文件成功。
    /// 示例：`../escape.txt` 与 `safe/link.txt` 均不存在，`safe/ok.txt` 保留。
    #[test]
    fn path_traversal_and_symlink_like_unix_modes_do_not_escape() {
        let dir = scratch("paths");
        let zip_path = dir.join("a.zip");
        let mut w = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
        // 重新创建归档：前两个条目之外追加一个 Unix symlink mode 条目，验证不会按链接写出。
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        w.start_file("../escape.txt", options).unwrap();
        w.write_all(b"bad").unwrap();
        w.start_file("safe/ok.txt", options).unwrap();
        w.write_all(b"ok").unwrap();
        let link_options = options.unix_permissions(0o120_777);
        w.start_file("safe/link.txt", link_options).unwrap();
        w.write_all(b"../../escape.txt").unwrap();
        w.finish().unwrap();
        // zip 2.6 的 writer 会屏蔽 unix_permissions 的高四位；直接把测试条目的中央目录标记为 Unix symlink。
        let mut bytes = fs::read(&zip_path).unwrap();
        let eocd = bytes.len() - 22;
        let cd = u32::from_le_bytes(bytes[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
        let name = b"safe/link.txt";
        let header = (cd..bytes.len() - 4)
            .find(|&i| {
                bytes[i..].starts_with(b"PK\x01\x02") && bytes[i + 46..i + 46 + name.len()] == *name
            })
            .expect("link central header");
        bytes[header + 4..header + 6].copy_from_slice(&((3u16 << 8) | 20).to_le_bytes());
        bytes[header + 38..header + 42].copy_from_slice(&(0o120_777u32 << 16).to_le_bytes());
        fs::write(&zip_path, bytes).unwrap();
        let out = dir.join("out");
        let mut messages = Vec::new();
        let summary = unpack(&zip_path, &out, 0, |line| messages.push(line)).unwrap();
        assert_eq!(
            summary,
            Summary {
                files: 1,
                failed: 2
            },
            "messages: {messages:#?}"
        );
        assert!(!dir.join("escape.txt").exists());
        assert_eq!(fs::read(out.join("safe/ok.txt")).unwrap(), b"ok");
        assert!(!out.join("safe/link.txt").exists());
        cleanup(&dir);
    }
}
