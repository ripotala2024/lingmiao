//! macOS login-session supervisor. The job belongs to launchd, not to Tauri.
//! Do not take over an already-running external or legacy process automatically.
use std::{fs, os::unix::fs::{MetadataExt, OpenOptionsExt}, path::{Path, PathBuf}, process::Command};

const LABEL: &str = "com.lingmiao.cloudcli.service";
const SIGNATURE: &str = "<!-- LingMiao managed CloudCLI service v1 -->";

fn paths() -> Result<(PathBuf, PathBuf), String> {
    let home = crate::platform::home_dir().ok_or("cloudcli.service.ownerPathUnavailable")?;
    Ok((home.join("Library/LaunchAgents").join(format!("{LABEL}.plist")),
        home.join(".cloudcli/lingmiao-service-paused")))
}

fn domain() -> String { format!("gui/{}", unsafe { libc::geteuid() }) }
fn target() -> String { format!("{}/{LABEL}", domain()) }

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
        .replace('"', "&quot;").replace('\'', "&apos;")
}

fn plist(program: &str, port: Option<u16>, env: &[(String, String)], log: &Path) -> String {
    let mut args = format!("<string>{}</string><string>start</string>", xml(program));
    if let Some(port) = port {
        args.push_str(&format!("<string>--port</string><string>{port}</string>"));
    }
    let env = env.iter().map(|(k, v)| format!("<key>{}</key><string>{}</string>", xml(k), xml(v)))
        .collect::<Vec<_>>().join("");
    let log = xml(&log.to_string_lossy());
    format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
{SIGNATURE}
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array>{args}</array>
<key>EnvironmentVariables</key><dict>{env}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>ExitTimeOut</key><integer>15</integer>
<key>StandardOutPath</key><string>{log}</string>
<key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#)
}

fn owned_file(path: &Path) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o022 != 0 {
        return Err("cloudcli.service.supervisorConflict".into());
    }
    let data = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if !data.contains(SIGNATURE) || !data.contains(&format!("<key>Label</key><string>{LABEL}</string>")) {
        return Err("cloudcli.service.supervisorConflict".into());
    }
    Ok(true)
}

#[derive(Debug, Default)]
pub(super) struct Job { pub registered: bool, pub loaded: bool, pub pid: Option<u32> }

fn parse_job(text: &str, path: &Path) -> Result<Option<u32>, String> {
    let expected = path.to_str().ok_or("cloudcli.service.supervisorConflict")?;
    if !text.lines().any(|line| line.trim().strip_prefix("path = ") == Some(expected)) {
        return Err("cloudcli.service.supervisorConflict".into());
    }
    Ok(text.lines().find_map(|line| line.trim().strip_prefix("pid = ")
        .and_then(|value| value.parse::<u32>().ok()).filter(|pid| *pid > 0)))
}

pub(super) fn inspect() -> Result<Job, String> {
    let (path, _) = paths()?;
    let registered = owned_file(&path)?;
    let out = Command::new("/bin/launchctl").args(["print", &target()]).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        let message = String::from_utf8_lossy(&out.stderr);
        if message.contains("Could not find service") || message.contains("Could not find specified service") {
            return Ok(Job { registered, ..Job::default() });
        }
        return Err(format!("launchctl print: {}", message.trim()));
    }
    if !registered { return Err("cloudcli.service.supervisorConflict".into()); }
    let pid = parse_job(&String::from_utf8_lossy(&out.stdout), &path)?;
    Ok(Job { registered, loaded: true, pid })
}

fn launchctl(args: &[&str]) -> Result<(), String> {
    let out = Command::new("/bin/launchctl").args(args).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else {
        Err(format!("launchctl {}: {}", args[0], String::from_utf8_lossy(&out.stderr).trim()))
    }
}

fn write_new(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
        .open(path).map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| {
        let _ = fs::remove_file(path);
        e.to_string()
    })
}

fn remove(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub(super) fn paused() -> Result<bool, String> {
    let (_, pause) = paths()?;
    Ok(pause.exists())
}

pub(super) fn set_paused() -> Result<(), String> {
    let (_, pause) = paths()?;
    fs::create_dir_all(pause.parent().ok_or("cloudcli.service.ownerPathUnavailable")?)
        .map_err(|e| e.to_string())?;
    if !pause.exists() { write_new(&pause, "paused\n")?; }
    Ok(())
}

pub(super) fn start(port: Option<u16>, explicit: bool) -> Result<(), String> {
    let (path, pause) = paths()?;
    if !explicit && paused()? { return Ok(()); }
    let job = inspect()?;
    if job.loaded { return Ok(()); }
    if super::read_marker().and_then(|marker| marker.pid).is_some_and(super::pid_alive) {
        if explicit { return Err("cloudcli.service.externalRunning".into()); }
        return Ok(());
    }
    if !job.registered {
        let program = crate::platform::detect_path("cloudcli");
        if !Path::new(&program).is_absolute() || !Path::new(&program).is_file() {
            return Err("cloudcli.service.notInstalled".into());
        }
        let settings = crate::app_settings::load_settings_internal();
        let claude_path = super::resolve_claude_cli_path(&settings.claude_path, || crate::platform::detect_path("claude"));
        let mut env = super::spawn_env(crate::platform::login_shell_path(), &claude_path);
        // Preserve explicit non-secret server settings; never serialize arbitrary
        // inherited credentials into a launchd property list.
        for key in ["HOST", "SERVER_PORT", "PORT", "DATABASE_PATH"] {
            if let Ok(value) = std::env::var(key) {
                if !value.is_empty() { env.push((key.to_string(), value)); }
            }
        }
        let log = pause.with_file_name("lingmiao-cloudcli-service.log");
        fs::create_dir_all(log.parent().ok_or("cloudcli.service.ownerPathUnavailable")?).map_err(|e| e.to_string())?;
        match fs::symlink_metadata(&log) {
            Ok(meta) if meta.is_file() && meta.uid() == unsafe { libc::geteuid() } => {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
            }
            Ok(_) => return Err("cloudcli.service.supervisorConflict".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => write_new(&log, "")?,
            Err(e) => return Err(e.to_string()),
        }
        fs::create_dir_all(path.parent().ok_or("cloudcli.service.ownerPathUnavailable")?).map_err(|e| e.to_string())?;
        // Validate the complete plist before publishing it, with no shell interpolation.
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        write_new(&temp, &plist(&program, port, &env, &log))?;
        let valid = Command::new("/usr/bin/plutil").arg("-lint").arg(&temp).status();
        if !valid.is_ok_and(|status| status.success()) {
            let _ = remove(&temp);
            return Err("cloudcli.service.supervisorConflict".into());
        }
        let published = fs::hard_link(&temp, &path).map_err(|e| e.to_string());
        let _ = remove(&temp);
        published?;
    }
    // Respect explicit stop across APP restarts. Only explicit start clears it.
    if explicit { launchctl(&["enable", &target()])?; }
    let path_str = path.to_str().ok_or("cloudcli.service.supervisorConflict")?;
    launchctl(&["bootstrap", &domain(), path_str])?;
    if explicit { remove(&pause)?; }
    Ok(())
}

pub(super) fn stop() -> Result<bool, String> {
    let (path, _) = paths()?;
    let job = inspect()?;
    if !job.registered { return Ok(false); }
    // Persist intent first; disabling and unloading prevent KeepAlive respawn.
    set_paused()?;
    launchctl(&["disable", &target()])?;
    if job.loaded { launchctl(&["bootout", &target()])?; }
    if inspect()?.loaded { return Err("cloudcli.service.supervisorConflict".into()); }
    remove(&path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plist_has_independent_keepalive_and_escaped_arguments() {
        let data = plist("/a&b/cloudcli", Some(3001), &[("PATH".into(), "/x<y".into())], Path::new("/a/log"));
        assert!(data.contains("<key>KeepAlive</key><true/>"));
        assert!(data.contains("<key>RunAtLoad</key><true/>"));
        assert!(data.contains("/a&amp;b/cloudcli"));
        assert!(data.contains("/x&lt;y"));
        assert!(data.contains("<string>--port</string><string>3001</string>"));
    }
    #[test]
    fn only_the_exact_loaded_plist_can_be_managed() {
        let path = Path::new("/home/Library/LaunchAgents/our.plist");
        assert_eq!(parse_job("path = /home/Library/LaunchAgents/our.plist\npid = 42", path).unwrap(), Some(42));
        assert!(parse_job("path = /tmp/other.plist\npid = 42", path).is_err());
        assert_eq!(parse_job("path = /home/Library/LaunchAgents/our.plist", path).unwrap(), None);
    }
}
