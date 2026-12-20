# Crux for VS Code (`vscode-crux`)

Language support for **Crux (`.rx`)** and **RXD (`.rxd`)** manifests in Visual Studio Code and compatible editors.

## Features

- **Syntax highlighting, icons, and brackets:** TextMate grammars and custom `.rx` / `.rxd` file icons (plus an optional **Crux File Icons** icon theme), nested `/* /* */ */` block comments, `"text {expr}"` string interpolation, unit suffixes, bidirectional character checks, and `.rxd` manifest highlighting.
- **Language server integration:** Connects to `crux lsp` for plain-English diagnostics, `crux --explain` quick-fixes, document outline symbols, hover info, go-to-definition, completion, semantic tokens, and formatting.
- **Project tools:** CodeLens shortcuts above `fn main()` and in `crux.rxd`, `summon` dependency commands (`tree`, `audit`, `conflicts`), workspace tasks (`build`, `check`, `selfcheck`, `summon tree`, `summon audit`), status bar OS capability indicator, and Test Explorer integration for `tests/run_all.rx` suites.
- **Web extension entry:** Lightweight declarative grammar/config support (`src/web/extension.js`) for browser-based editors such as `vscode.dev`.

## Quick Install

Install the verified `.vsix` directly into VS Code from [GitHub Releases](https://github.com/Crux-Lang/vscode-crux/releases/tag/v0.1.0):

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Crux-Lang/vscode-crux/main/scripts/install.ps1 | iex
```

**Linux / macOS:**
```sh
curl -fsSL https://raw.githubusercontent.com/Crux-Lang/vscode-crux/main/scripts/install.sh | sh
```

Or download [`crux-lang-0.1.0.vsix`](https://github.com/Crux-Lang/vscode-crux/releases/download/v0.1.0/crux-lang-0.1.0.vsix) and run `code --install-extension crux-lang-0.1.0.vsix`.

## Requirements

Syntax highlighting, snippets, and bracket configuration work out of the box. For diagnostics, formatting, and navigation, install the `crux` toolchain from [Crux-Lang/Crux](https://github.com/Crux-Lang/Crux) so `crux` is available in your `PATH`, `%LOCALAPPDATA%\crux\bin` (Windows), `~/.local/bin`, `~/.crux/bin`, or configure `crux.serverPath` in settings.

## Packaging Locally

Build a `.vsix` package with Python 3 (no `npm` build step required):

```sh
python3 scripts/package_vsix.py
code --install-extension crux-lang-0.1.0.vsix
```

Validate grammars, snippets, and icons locally:

```sh
node tests/lsp_e2e.mjs --static-only
```

Or run the full live LSP end-to-end suite against a built `crux` binary:

```sh
CRUX_BIN=/path/to/crux node tests/lsp_e2e.mjs
```

## License

MIT. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
