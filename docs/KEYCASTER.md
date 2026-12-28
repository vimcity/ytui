# Key display for terminal demos

## This recording

The promotional cut has a small, warm-colored **key badge on the right**. `scripts/record-kitty.py` timestamps only the keys its own demo automation sends to its disposable Kitty window. `scripts/export-demo.py` adds the badge during export and scales both the footage and key timings to 2× speed.

It is an export overlay, **not a live terminal plugin or global keyboard logger**. No accessibility/input-monitoring permission or additional GUI app is used. The only typed text is the scripted public query “Vsauce” and local filter “Casually Explained.” Do not reuse this logging path for credential-entry automation.

## Could this live in Rex?

Yes, a reusable, per-terminal recording-mode key display is a sensible terminal feature. A Rex-side input observer plus a non-focusable HUD would avoid adding a keycaster separately to each TUI. The installed public interfaces do not establish that complete facility:

- Rex 1.1.0-preview.4 / API revision 69 documents `rex.bind(key, callback)` for particular shortcuts. A callback can let the key-binding chain continue, but this is not a documented passive wildcard input subscription. Existing bindings would need testing.
- The inspected `client.key`, block-event and terminal-input methods **send** input; they do not observe every key typed into another terminal. The documented terminal event list does not list a typed-key stream.
- Floating block layers exist and may provide a display surface, but arranging a layer does not solve observing input or promise a ready-made keycaster plugin API.

So no Rex plugin was installed or fabricated here. A small scoped experiment or maintainer-supported hook is the next step, not changing the user's existing key bindings to log everything.

A PTY-wrapper implementation is another possibility without a global GUI logger. It can see bytes it forwards to its own child, but must handle raw mode, resize/signals, escape sequences, and native image/cursor positioning. It cannot see Rex-consumed shortcuts or reliably reconstruct physical key-up events. It is more than simply printing `showkey` beside a TUI.

## Privacy requirements for a live version

- Explicit opt-in for one selected demo terminal; visible armed state and an immediate pause control.
- Ephemeral navigation/shortcut labels by default; no background persistence or pasted-text capture.
- Secret-entry suppression must not rely on echo alone: raw-mode TUIs also disable echo, and secrets can appear in ordinary text fields.
- No global input hook, recording of unrelated panes, or automatic enablement on normal app startup.

## Evidence / entry points

Read-only investigation on 2026-12-27; no live Rex hooks or overlays were enabled:

- `rex --autostart=false api list`
- `rex --autostart=false api describe session.new_layer`
- `rex --autostart=false api describe com.superlogical.terminal.input_mode`
- [Rex keyboard shortcuts](https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts.md)
- [Rex Lua reference](https://www.superlogical.com/rex/docs/reference/lua.md)
- [Rex event reference](https://www.superlogical.com/rex/docs/reference/events.md)

These findings are limited to the inspected installed/public interfaces, not a claim that internal or future Rex implementations cannot support the feature.
