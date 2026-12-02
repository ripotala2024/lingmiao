# Startup recovery and local service discovery

The reported Mac GUI titled "主干预览" shows a project in a temporary directory. This is evidence of a preview fixture, not proof that real user data was deleted. The launcher is outside the repository and was not inspected. The APP must never silently cross from a disposable HOME into the login account's data.

- macOS compares effective HOME with the account's actual login directory via the OS account record. Isolated HOME shows both paths and disables persistent service management and automatic history import. It does not read another HOME's projects, passwords or DB.
- Markerless local CloudCLI detection checks the actual loopback health response (status, version, install mode); no PID/ownership is inferred. A live or occupied port is not taken over. Reset also checks port conflicts and supervisor ownership. APP starts only a missing service in the real HOME.
- Startup uses the saved account configuration; no password guessing or re-registration. GET /api/projects with skipSynchronization=0 delegates the initial / explicit scan to CloudCLI's existing native synchronizer. A 120s request budget and visible failure are distinct from normal snapshots (skipSynchronization=1). The returned index is not a guarantee that every native transcript was successfully parsed.
- The initial successful scan per data directory/address/account adds navigation shortcuts for existing verified local directories; canonical paths and stable IDs must be unique. Preserve all existing project metadata and scoped links; skip ambiguous/conflicting/unreadable/active legacy records. No writes to CloudCLI DB, no legacy task imports or deletions.
- Completion is recorded only after navigation persistence. Routine startup uses lightweight snapshots and matches unresolved existing shortcuts without resurrecting removed shortcuts. Explicit rescan can re-add previously removed shortcuts (UI explains this).
- Visible initialization steps, data directory, service status, saved credential presence, failure/retry and summary. Successful login/service start queues recovery on the welcome screen; transient connection/scan failures get at most two timed retries, avoiding interruption of active session views. Settings offers manual scan; actual data directory is shown in environment settings.

## Mac acceptance
1. Launch from normal terminal with real HOME; confirm old project list and credential state. No automatic overwrites or resets.
2. Run a separately started CloudCLI on 3001 with valid health and no usable marker; confirm read-only external service and no duplicate process. If account not saved, sign in using existing account via settings, then return home.
3. Initial scan must discover historic native sessions and match / append local projects. Retry after offline/timeout; repeat launch without duplication. Test missing paths, symlinks, conflicting ID and remote address; preserve old APP files.
4. Launch with a disposable HOME: display actual data directory and isolated warning; no persistent launchd registration and no import of real projects. Verify real HOME data remains unchanged.
5. Test explicit rescan, account change, normal exit and CloudCLI continuing independently. Real machine evidence is separate from CI.
