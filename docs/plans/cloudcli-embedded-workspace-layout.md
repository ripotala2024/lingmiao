# Main workspace layout closure (D10.1–D10.5, 2026-12-01)

User confirmed: retain APP project rail and session list, clicking a session opens the interactive CloudCLI workspace in the same main window. External browser and separate authenticated window are explicit actions in the fixed top header. Read-only preview is a fallback, not the normal session interface.

- macOS enables embedded-cloudcli by default; LINGMIAO_DISABLE_EMBED=1 or --no-default-features provides fallback for diagnosis. Windows/Linux do not use native child webviews in this slice.
- A single child WebView per visible selection, scoped to the exact instance/account/project/session. Same-origin navigation, no new windows, incognito storage, main-view-only IPC and target-specific revocation remain required. Tool commands verify the current native route before dispatch.
- CloudCLI companion contract (cloud-cli PR #18): health advertises workspaceEmbed:1, presentation flag in isolated sessionStorage hides duplicate navigation, native tab event changes chat/files/git/shell without reloading. No business/data changes. Older servers still embed the full page; native tabs work, APP shortcuts report lack of support rather than opening extra windows.
- Browser links are freshly verified and carry no APP JWT. Separate windows are deliberately requested. Preview fallback actions are at the top, never below message history.
- Existing APP local maintenance terminal is retained. No service lifecycle or database change in this PR.

## Real Mac acceptance
1. Install/build normal APP (no experimental env). Select local and saved remote sessions and create a new session. Native workspace is in APP, no new window or read-only request on normal click.
2. With companion CloudCLI version, no repeated project sidebar. Old server full-page compatibility is honest. Switch right toolbar files/Git/Shell; no close/reopen, new window or chat draft loss. Browser and independent window appear only on explicit click, same exact session, normal browser login.
3. Resize, collapse session rail, open local terminal/settings, switch projects rapidly, hide/show and minimize; child must not overlay APP chrome/dialogs. Change local/remote credentials and ensure only affected target is revoked. No privileged IPC from child. Verify native chat, focus, editor and shell.
4. Exit APP and observe continued service/session access. Native compilation and unit tests are not a substitute for live UI acceptance.
