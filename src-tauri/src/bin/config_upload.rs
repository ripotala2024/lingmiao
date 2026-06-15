//! 开发者工具：加密 configs/ 下明文并经 ossutil 上传 OSS。
//! 用法：cargo +stable run --bin config_upload -- [--only common|api|search] [--serial <s>]
use lingmiao_lib::common_config::{encrypt_and_compress, LingmiaoCredentials};
use std::path::{Path, PathBuf};
use std::process::Command;

/// 单个待处理配置文件的规格
struct FileSpec {
    /// 相对工程根的源明文路径
    src: &'static str,
    /// 上传到 OSS 的目标文件名
    oss_name: &'static str,
    /// true=JSON（加密前校验语法），false=纯文本（如 yaml，不校验）
    json_mode: bool,
    /// --only 选择器关键字
    key: &'static str,
}

fn file_specs() -> Vec<FileSpec> {
    vec![
        FileSpec { src: "configs/commonConfigs.json", oss_name: "commonConfigs.enc", json_mode: true, key: "common" },
        FileSpec { src: "configs/apiConfigs-cc.json", oss_name: "apiConfigs.enc", json_mode: true, key: "api" },
        FileSpec { src: "configs/search-ak.yaml", oss_name: "search-ak.enc", json_mode: false, key: "search" },
    ]
}

/// serial 优先级：命令行参数 > 环境变量 SERIAL_NUMBER > lingmiao.json 的 serial 字段
fn resolve_serial(
    arg: Option<String>,
    env: Option<String>,
    lingmiao_json: Option<&str>,
) -> Result<String, String> {
    let from_file = lingmiao_json
        .and_then(|raw| serde_json::from_str::<LingmiaoCredentials>(raw).ok())
        .map(|c| c.serial)
        .filter(|s| !s.is_empty());
    let serial = arg
        .filter(|s| !s.is_empty())
        .or_else(|| env.filter(|s| !s.is_empty()))
        .or(from_file)
        .ok_or_else(|| "未找到序列号：请用 --serial 传入，或设置 SERIAL_NUMBER，或在 GUI 灵妙设置里保存序列号".to_string())?;
    validate_serial(&serial)?;
    Ok(serial)
}

/// 序列号字符集校验（与 download_enc 同款：仅 [A-Za-z0-9_-]）
fn validate_serial(serial: &str) -> Result<(), String> {
    if serial.is_empty()
        || !serial.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("序列号格式非法".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_serial_priority() {
        let file = r#"{"api_key":"k","serial":"FROMFILE","git_token":""}"#;
        // 参数优先
        assert_eq!(
            resolve_serial(Some("ARG".into()), Some("ENV".into()), Some(file)).unwrap(),
            "ARG"
        );
        // 无参数 -> 环境变量
        assert_eq!(
            resolve_serial(None, Some("ENV".into()), Some(file)).unwrap(),
            "ENV"
        );
        // 无参数无环境 -> 文件
        assert_eq!(resolve_serial(None, None, Some(file)).unwrap(), "FROMFILE");
        // 全空 -> 报错
        assert!(resolve_serial(None, None, None).is_err());
        // 空字符串视为未提供
        assert_eq!(
            resolve_serial(Some("".into()), None, Some(file)).unwrap(),
            "FROMFILE"
        );
    }

    #[test]
    fn test_validate_serial() {
        assert!(validate_serial("nKlt485EPFrsXpV8").is_ok());
        assert!(validate_serial("with-dash_under").is_ok());
        assert!(validate_serial("bad/slash").is_err());
        assert!(validate_serial("bad space").is_err());
        assert!(validate_serial("").is_err());
    }

    #[test]
    fn test_file_specs_complete() {
        let specs = file_specs();
        assert_eq!(specs.len(), 3);
        assert!(specs.iter().any(|s| s.key == "common" && s.json_mode));
        assert!(specs.iter().any(|s| s.key == "search" && !s.json_mode));
    }

    #[test]
    fn test_arg_value() {
        let args = vec![
            "bin".to_string(),
            "--only".to_string(),
            "common".to_string(),
            "--serial".to_string(),
            "ABC".to_string(),
        ];
        assert_eq!(arg_value(&args, "--only"), Some("common".to_string()));
        assert_eq!(arg_value(&args, "--serial"), Some("ABC".to_string()));
        assert_eq!(arg_value(&args, "--missing"), None);
    }
}

fn main() {
    std::process::exit(run());
}

/// 读取 ~/.lingmiao/lingmiao.json 原文（不存在返回 None）
fn read_lingmiao_json() -> Option<String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()?;
    let path = PathBuf::from(home).join(".lingmiao").join("lingmiao.json");
    std::fs::read_to_string(path).ok()
}

/// 检测 ossutil 是否可用
fn ossutil_exists() -> bool {
    Command::new("ossutil")
        .arg("--version")
        .output()
        .map(|o| o.status.success() || !o.stdout.is_empty() || !o.stderr.is_empty())
        .unwrap_or(false)
}

/// 处理单个文件：读 ->（JSON 校验）-> 加密 -> 写临时 .enc -> ossutil cp 上传
/// 返回 Ok(true)=已处理上传，Ok(false)=源文件不存在已跳过
fn process_one(spec: &FileSpec, serial: &str, root: &Path) -> Result<bool, String> {
    let src_path = root.join(spec.src);
    if !src_path.exists() {
        eprintln!("⚠️  跳过：源文件不存在 {}", spec.src);
        return Ok(false);
    }
    eprintln!("正在加密 {} ...", spec.src);
    let bytes = std::fs::read(&src_path).map_err(|e| format!("读取 {} 失败: {e}", spec.src))?;
    if spec.json_mode {
        serde_json::from_slice::<serde_json::Value>(&bytes)
            .map_err(|e| format!("{} 不是合法 JSON: {e}", spec.src))?;
    }
    let enc = encrypt_and_compress(&bytes, serial)?;
    let enc_path = src_path.with_extension("enc");
    std::fs::write(&enc_path, &enc).map_err(|e| format!("写入 {:?} 失败: {e}", enc_path))?;
    eprintln!("✅ 加密完成 {} ({} 字节)", spec.oss_name, enc.len());

    let oss_uri = format!("oss://lingmiao-download/ccs/{serial}/{}", spec.oss_name);
    eprintln!("正在上传 {oss_uri} ...");
    let status = Command::new("ossutil")
        .args(["cp", "-f"])
        .arg(&enc_path)
        .arg(&oss_uri)
        .status()
        .map_err(|e| format!("调用 ossutil 失败: {e}"))?;
    if !status.success() {
        return Err(format!("ossutil 上传失败：{} (exit {:?})", spec.oss_name, status.code()));
    }
    eprintln!("✅ 上传完成 {oss_uri}\n");
    Ok(true)
}

fn run() -> i32 {
    let args: Vec<String> = std::env::args().collect();
    let only = arg_value(&args, "--only");
    let serial_arg = arg_value(&args, "--serial");

    // 工程根 = 当前工作目录（约定从工程根或经 upload.sh 切到工程根运行）
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    let serial = match resolve_serial(
        serial_arg,
        std::env::var("SERIAL_NUMBER").ok(),
        read_lingmiao_json().as_deref(),
    ) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("❌ {e}");
            return 1;
        }
    };
    eprintln!("序列号: {}***", &serial.chars().take(3).collect::<String>());

    if !ossutil_exists() {
        eprintln!("❌ 未找到 ossutil，请先安装并配置 ~/.ossutilconfig");
        return 1;
    }

    let specs = file_specs();
    let selected: Vec<&FileSpec> = match &only {
        Some(k) => {
            let v: Vec<&FileSpec> = specs.iter().filter(|s| s.key == k).collect();
            if v.is_empty() {
                eprintln!("❌ --only 取值非法：{k}（可选 common|api|search）");
                return 1;
            }
            v
        }
        None => specs.iter().collect(),
    };

    let mut uploaded = 0;
    for spec in selected {
        match process_one(spec, &serial, &root) {
            Ok(true) => uploaded += 1,
            Ok(false) => {}
            Err(e) => {
                eprintln!("❌ {e}");
                return 1;
            }
        }
    }
    eprintln!("========== 完成：上传 {uploaded} 个文件 ==========");
    0
}

/// 从 argv 取 `--flag value` 形式的值
fn arg_value(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1).cloned())
}
