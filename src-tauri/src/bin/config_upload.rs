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
}

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    eprintln!("config_upload: 占位，待 Task 5 实现");
    0
}
