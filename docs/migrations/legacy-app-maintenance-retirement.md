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

The underlying Tauri commands and compatibility components remain temporarily available so existing projects and stored task/session data are not invalidated while the CloudCLI and Harness replacement contracts are finalized.

## Follow-up stages

1. Remove the unreachable backend commands and claude-mem worker repair paths after the Harness Doctor ownership contract is verified.
2. Remove obsolete maintenance components and translations after downstream references are gone.
3. Replace the remaining APP task execution wiring only after CloudCLI session mapping and core-scenario acceptance are available.

No existing project data, task history, or session records are deleted by this stage.

## Frontend follow-up completed

The next desktop UI cleanup removes the remaining legacy maintenance surfaces from the normal APP workflow:

- the Welcome page no longer exposes the local Skill Hub or routes Skill Hub projects through the APP
- project settings no longer edits or suggests legacy Run Scripts entries
- Lingmiao Settings no longer exposes plugin-marketplace credentials in the APP
- CloudCLI settings keep service, account, session-name, embedded-window, and remote-connection controls, while Node.js and CloudCLI installation/update cards are owned outside the APP

The existing project configuration and stored script entries remain on disk. This change removes their APP editing and execution entry points without deleting user data. The legacy Tauri commands and compatibility modules remain until the Harness Doctor and CloudCLI contracts complete their backend cleanup.
