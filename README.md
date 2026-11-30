# Crux for VS Code (`vscode-crux`)

Language support for **Crux (`.rx`)** and **RXD (`.rxd`)** manifests in Visual Studio Code and compatible editors.

## Features

- **Syntax highlighting, icons, and brackets:** TextMate grammars and custom `.rx` / `.rxd` file icons (plus an optional **Crux File Icons** icon theme), nested `/* /* */ */` block comments, `"text {expr}"` string interpolation, unit suffixes, bidirectional character checks, and `.rxd` manifest highlighting.
- **Language server integration:** Connects to the `crux lsp` command from the Crux compiler for diagnostics, `crux explain` quick-fixes, document outline symbols, hover info, go-to-definition, completion, semantic tokens (`secret`, `tainted`, `unchecked`, `bakePure`, `osContract`), and formatting.
- **Project tools:** CodeLens shortcuts above `fn main()` and in `crux.rxd`, workspace tasks (`build`, `test`, `check`, `verify`), status bar OS capability indicator, and Test Explorer integration.
- **Web extension entry:** Lightweight declarative grammar/config support (`src/web/extension.js`) for browser-based editors such as `vscode.dev`.

## Requirements

Syntax highlighting, snippets, and bracket configuration work out of the box. For diagnostics, formatting, and navigation, install the `crux` toolchain from [github.com/Crux-Lang](https://github.com/Crux-Lang) so `crux` is available in your `PATH`, `~/.local/bin`, `~/.crux/bin`, or configure `crux.serverPath` in settings.

## Packaging Locally

Build a `.vsix` package with Python 3 (no `npm` build step required):

```sh
python3 scripts/package_vsix.py
code --install-extension crux-lang-1.0.0.vsix
```

Or run the end-to-end verification tests (requires `node` and a built `crux` binary):

```sh
CRUX_BIN=../crux/bin/crux node tests/lsp_e2e.mjs
```

## License

MIT. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
