# CloudCLI-first startup cutover (2026-12-01)
User's Mac acceptance identified two blockers: APP exit must not stop the local service, and project shortcuts must show CloudCLI-native sessions instead of local tasks.

## Decisions
- D05: local macOS CloudCLI started by the APP uses a user LaunchAgent with RunAtLoad and KeepAlive. Explicit stop persists a pause marker and unloads/disables only our job. No automatic termination or adoption of already-running external/legacy servers; stop an owned legacy process explicitly, then start the supervised service. No privilege elevation.
- D10/D11: preserve project navigation and preferences; on startup, associate uniquely matching local paths from the authenticated CloudCLI snapshot. Existing scoped links are never silently retargeted. Ambiguous, conflicting and unavailable projects remain unlinked; retry via APP restart or explicit association. Do not copy task metadata, recreate native sessions, or delete old files.
- CloudCLI task view is the default; local Agent execution and discovery are retired, including for unlinked projects. Ordinary maintenance terminal remains. Project indicators use scoped CloudCLI running observations; no fabricated permission-wait count. The old overview and timeline entry point at the CloudCLI overview.
- Mac native CI checks compilation and pure LaunchAgent tests; actual launchctl lifecycle requires a logged-in Mac. Windows and Linux existing behavior is unchanged in this slice.

## Acceptance on actual Mac
1. Start with an existing project list and CloudCLI data. Check names, order, avatars, exact scope and native session totals. Verify no task files or CloudCLI sessions are duplicated or deleted.
2. Restart the APP twice; successful links remain unchanged. Test unavailable, mismatched and ambiguous instances and manually associate unmatched projects.
3. New service: verify launchctl print gui/<uid>/com.lingmiao.cloudcli.service, service marker and actual health. Close APP fully while a session is running; verify browser/mobile connection and continued execution. Reopen APP; same service PID. Kill only the service in a disposable test environment; verify new PID and health. Reboot/login; verify autostart. Explicit Stop; verify no restart after APP reopen/login until explicit Start.
4. Existing externally started service must never be stopped or overwritten. Existing APP-owned legacy process remains live until explicit stop/start; no session interruption for automatic adoption.
5. Verify file/Git/Shell entry routing, no local Agent task fallback, pagination and cross-account isolation. Permission-wait counters are not claimed until a structured upstream contract exists.
