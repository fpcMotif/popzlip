# popzlip in Blood: notes for developers

[The main README](../README.md) says what popzlip does and how to use it. This page is for people who want to change it. `workspace.blood` pins the version of Blood, 0.0.25.

## Where things are

- `main.blood` reads the command line. `daemon.blood` is the running app: one loop that takes an event and acts on it.
- `session.blood` decides when the popup opens and closes, and when a selection is read. A press is `Released` or `Held { .. }`, so drags without a press cannot be counted.
- `actions.blood` and `math.blood` find the actions for a text, `run.blood` carries them out, and `popup.blood` lays out the buttons.
- `config.blood` and `preferences.blood` read and save the settings. `mcp.blood` answers AI agents.
- `tree.blood` reads the settings files of extensions, `extension.blood` decides what applies, and `launch.blood` runs it.
- `settings/` is the settings window, a program of its own made from BloodHeroUI components. `look.blood` and `drop.blood` in that folder draw the Blood theme.
- `mac.blood` names the C functions that the Blood code calls. `native/shim.m` talks to the Mac. `native/bridge.m` adds the event queue, the glass and the way to the settings window, and `native/program.h` runs programs beside the app. The Mac's callbacks only put events in the queue, so Blood never runs inside one.
- `native/fake.c` is a pretend Mac for tests. It reads events from a file and writes down what the app does.

## Test and build

- `./check.sh` runs the tests, builds and signs `build/PopzlipBlood.app`, and shows the popup twice.
- `blood test` runs only the tests.
- `tests/linux.sh` runs the whole app on Linux with the pretend Mac, and compares what it does with the `.expected` files in `tests/`.

`session_tests.blood` tries every order of presses, drags, releases, scrolls, Escape, timers and changed settings, up to twelve selections and popups. No order breaks a rule. It also builds seven mistakes into the session, one at a time, and finds each one.

## PopClip extensions

Put `.popclipext` folders or snippet files in `~/.config/popzlip/extensions`. popzlip reads them when it starts and each time the settings window comes to the front. `popzlip extensions` lists them and says why one cannot run. Extensions run programs with your rights, so add only those you trust.

- Works: links, shell scripts in any language, AppleScripts, Mac services and key presses, with their options, requirements, regex, app lists, and the steps before and after. The settings window saves the switches and options in `~/.config/popzlip/extensions.json`.
- Does not work: JavaScript extensions, those that need the selection's formatting or the browser's address, submenus and Shortcuts. Secret options stay empty, and buttons show names, not icons.

## Different from the TypeScript version

The TypeScript version is in [`scriptc` on the `main` branch](https://github.com/fpcMotif/popzlip/tree/main/scriptc).

- The popup appears when you release the mouse, if the app tells macOS which text is selected. The TypeScript version waits 45 ms first.
- The popup is a Liquid Glass capsule on macOS 26 and later, and a blurred one before that. The TypeScript version draws a flat box.
- The settings window has the theme and the extensions, and a running app uses changed settings at once.
- It runs PopClip extensions. The TypeScript version can read the settings of one with `parseYamlExtension`, but nothing calls it.
- The popup closes before its button's action runs, so that keys an extension presses reach the app in front.
- The panel that asks for Accessibility access does not follow the System Settings window, and there is no `permissions` command.
- Very large powers can differ in the last digit, because the two languages round them differently.

Both versions take `+49 30` for a calculation and answer `= 79`.
