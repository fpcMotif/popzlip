# popzlip

popzlip shows a small toolbar beside the text you select in any Mac app, so that you can save it, look it up or change it with one click. It works like [PopClip](https://www.popclip.app/), and it runs the PopClip extensions that need no JavaScript.

This branch holds only the version written in [Blood](https://github.com/anomalyco/blood), a language that compiles to native programs. The Zig and TypeScript versions are on [the `main` branch](https://github.com/fpcMotif/popzlip/tree/main).

## Build it and start it

You need a Mac with Apple silicon, macOS 15 or later, and Xcode's command line tools (`xcode-select --install`).

1. Build the app. The script downloads Blood 0.0.25 if you do not have it, runs the tests, and shows the popup twice for a few seconds.

   ```bash
   cd blood
   ./check.sh
   ```

2. Open the app.

   ```bash
   open build/PopzlipBlood.app
   ```

3. Turn on Accessibility access for it in System Settings, because macOS lets an app read selected text only with this permission. popzlip opens the right page, and it starts by itself once the permission is on.

Now select some text with the mouse, by dragging or with a double click. The popup closes when you click somewhere else, scroll or press Escape.

The commands below use `popzlip` for the program inside the app, `build/PopzlipBlood.app/Contents/MacOS/popzlip`. `popzlip --help` lists all of them.

## Choose the buttons

The popup shows `append`, `notes`, `drafts` and `claude`. This command picks other buttons and their order:

```bash
popzlip config set popup_actions "copy,search,calculate"
```

| Name | What the button does |
| :--- | :--- |
| `append` | Adds the text to the clipboard on a new line |
| `notes` | Adds the text to the note "Popzlip Inbox" in Notes |
| `drafts` | Saves the text in Drafts with the tag `popzlip` |
| `claude` | Opens a new chat with the text in the Claude app |
| `copy`, `cut` | Copy the text. `cut` does not remove it from where it is |
| `search` | Searches the web for the text |
| `open_url` | Opens a link |
| `email` | Starts an email to an address |
| `calculate` | Shows the result of a calculation such as `12 * 8`, and copies it when you click |
| `dictionary` | Looks up one word in Dictionary |
| `upper`, `lower`, `title` | Copy the text in UPPER, lower or Title case |
| `md_bold`, `md_code` | Copy the text as bold or as code in Markdown |
| `word_count` | Shows the number of words and of bytes |
| `terminal` | Runs the text as a command in `zsh`, at once and without a window |

`open_url`, `email`, `calculate` and `dictionary` appear only when the text fits. The name `paste` is accepted too, but its button does nothing.

## Change the settings

"Settings…" in the menu bar, or `popzlip settings`, opens a window for the theme (dark, light or blood) and for your extensions. `popzlip config list` prints the other settings, and `popzlip config set` changes one. A running popzlip uses these changes at once. The file is `~/.config/popzlip/config.json`.

## Add PopClip extensions

Put `.popclipext` folders or snippet files in `~/.config/popzlip/extensions`, then open the settings window. There you can switch each extension on or off and fill in its options. Extensions run programs with your rights, so add only those you trust.

popzlip runs extensions that use links, shell scripts, AppleScript, Mac services or key presses. [What works and what does not](blood/README.md#popclip-extensions) is in the notes for developers.

## Use it from an AI agent

`popzlip --mcp` runs a server for the Model Context Protocol (MCP), a standard way for AI agents to use tools. Add it to the settings of your agent, for example to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "popzlip": {
      "command": "/path/to/PopzlipBlood.app/Contents/MacOS/popzlip",
      "args": ["--mcp"]
    }
  }
}
```

| Tool | What it does |
| :--- | :--- |
| `popclip_get_selection` | Returns the text selected in the app in front |
| `popclip_list_actions` | Lists the actions for a text |
| `popclip_trigger_action` | Runs one action on a text |
| `popclip_read_clipboard` | Returns the text on the clipboard |
| `popclip_append_clipboard` | Adds a text to the clipboard on a new line |
| `popclip_get_stats` | Returns the server's memory use and how long it has run |

## Speed and size

These numbers were measured on 29 and 30 December 2026, on one Mac with other work running.

- **Mouse release to popup**: 3 to 5 ms, the medians of 4 rounds with 16 popups each. This holds for apps that tell macOS which text is selected. For the others, popzlip waits 45 ms and presses Copy. It then puts your clipboard back, unless something else has changed it in the meantime.
- **Finding the actions for a text**: 34 to 97 ns for texts from one word to a sum of 15 numbers. A longer sum takes longer.
- **Memory**: 15 MB while it waits. The settings window is a program of its own that uses 46 MB until you close it.
- **Size**: 0.8 MB for the popup's program and 3.2 MB for the whole app.

## License and thanks

popzlip is under the [MIT license](LICENSE). [Third-party material](blood/THIRD_PARTY.md) names the works by others that the app contains.

popzlip follows the popup and the extension format of [PopClip](https://www.popclip.app/) by [Pilotmoon Software](https://pilotmoon.com/). It also learned from [Xpop](https://github.com/DongqiShen/Xpop) by Dongqi Shen, an open-source alternative to PopClip written in Swift.
