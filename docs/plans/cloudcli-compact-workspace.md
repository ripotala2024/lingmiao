# CloudCLI compact workspace closure

User's Mac screenshot showed the native child covering part of the APP top actions and a duplicate right tool rail. CloudCLI already has native tabs and its own quick settings / commands panel.

- Remove the old right rail in CloudCLI mode. Keep local maintenance terminal and project settings in the session footer, including collapsed sidebar. Existing APP settings remain in the footer.
- Remove redundant workspace title and back button. Keep the two explicit external-open actions in a compact, non-scrolling APP header above the native child (not custom macOS titlebar chrome). Left-side navigation remains the return mechanism. Preview fallback still has explicit actions.
- Map the DOM host rectangle from its CSS viewport into the actual main WKWebView frame, with the parent NSView coordinate orientation, native scale ratios, and inward rounding. Confirm the main and child share the same parent before placing. Hide if bounds are invalid or while resizing; report native geometry lookup failure. Do not hardcode titlebar height. Existing origin/IPC isolation unchanged.
- Companion CloudCLI PR #20: default native Commands tab docked and open on desktop embedded views; narrow view starts closed and the native handle is available. Manual collapse, unpin and tab choice remain. Browser/mobile nonembedded preferences are untouched.
- CloudCLI upstream sync PR #19 was checked against the base; implementation files are unchanged there as of 5b61993. Recheck mergeability when landing.
- Test: top actions stay visible and clickable, no duplicate rail, native command panel initially opens, collapse works, resize/minimize/restore, standard and Retina displays, dialogs, left rail collapse and bottom maintenance terminal. Real Mac geometry/focus testing is still required; no claim of visual acceptance from compilation alone.
