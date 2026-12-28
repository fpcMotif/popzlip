# popzlip in Blood

A trial on Blood 0.0.22 of the whole selection popup: read the selection, show the pill, run the button.

- `session.blood`: when the popup opens and closes. A press is `Released` or `Held { .. }`, so drags without a press cannot be counted.
- `actions.blood`, `math.blood`, `popup.blood`, `config.blood`, `run.blood`, `mcp.blood`: the same rules as `scriptc/src`.
- `daemon.blood`: one loop that takes an event and acts on it.
- `native/bridge.m`: a queue and the glass on top of `scriptc/native/shim.m`, which is used unchanged. Blood never runs inside a Mac callback.

`./check.sh` tests, builds `build/PopzlipBlood.app`, shows the popup for a second and compares with the scriptc build. `tests/linux.sh` runs the app on a pretend Mac and compares it with `scriptc/src`.

## PopClip extensions

Put `.popclipext` folders or snippet files in `~/.config/popzlip/extensions` and start the app again. Extensions run programs with your rights, so add only those you trust. `popzlip extensions` lists them and says why one cannot run.

- Works: links, shell scripts in any language, AppleScripts, Mac services and key presses, with their options' default values, requirements, regex, app lists, and the steps before and after.
- Does not work: JavaScript extensions, those that need the selection's formatting or the browser's address, submenus and Shortcuts. There is no window to change an extension's options, and buttons show names, not icons.
- `tree.blood` reads the settings files, `extension.blood` decides what applies, `launch.blood` runs it, and `native/program.h` runs programs beside the app.

## The selection rules are checked in every order

`session_tests.blood` tries every order of presses, drags, releases, scrolls, Escape and timers, up to twelve selections and popups. No order breaks a rule. It also puts back three bugs that `scriptc/STATE_MACHINES.md` lists as fixed, and finds each one.

## Different from scriptc

- The popup is a Liquid Glass capsule on macOS 26, and a blurred one before that. scriptc draws a flat dark box.
- The window that follows System Settings while you grant access is not ported. The app opens the settings window and starts by itself once access is on.
- `settings` and `permissions` commands are not ported.
- It runs PopClip extensions. scriptc can read the settings of one with `parseYamlExtension`, but nothing calls it.
- The popup closes before its button's action runs, so that keys an extension presses reach the app in front.
- Very large powers can differ in the last digit, because the two languages round them differently.
- The menu bar and settings window still say "Popzlip TS", because that text is in the shared shim.
- Like scriptc, `+49 30` counts as math and gives `= 79`.
