# Legacy APP maintenance retirement

## Scope

This migration retires legacy maintenance entry points from the desktop APP navigation.

The APP keeps user-facing project navigation, CloudCLI access, and Claude Code/Codex configuration needed for host installation and updates. Harness Doctor owns hooks, skills, plugin synchronization, runtime initialization, diagnostics, and recovery.

## First stage

The first stage removes the visible APP entry points for:

- local memory and claude-mem maintenance
- Happy sessions
- Run Scripts
- local skill store
- Hooks maintenance
- Lingmiao initialization
- Lingmiao marketplace synchronization

The old Tauri maintenance commands, local memory service manager, automatic global-rule writer, and local plugin/skill initialization module are removed. Existing projects and stored task/session data are preserved because this cleanup does not delete project records, task history, session logs, or user configuration files.

## Follow-up stages

1. Remove obsolete maintenance components, tests, and translations after downstream references are gone.
2. Move remaining AI runtime recovery and hook installation flows to Harness Doctor.
3. Replace the remaining APP task execution wiring only after CloudCLI session mapping and core-scenario acceptance are available.

No existing project data, task history, or session records are deleted by this stage.
