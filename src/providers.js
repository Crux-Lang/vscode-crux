"use strict";

const cp = require("child_process");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { locateCruxBinary, findProjectRoot } = require("./binary");

const TOKEN_TYPES = [
  "function", "struct", "enum", "variable", "parameter",
  "keyword", "number", "string", "comment", "operator", "type"
];
const TOKEN_MODIFIERS = [
  "declaration", "readonly", "secret", "tainted", "unchecked", "bakePure", "osContract"
];
const SEMANTIC_LEGEND = new vscode.SemanticTokensLegend(TOKEN_TYPES, TOKEN_MODIFIERS);

function toRange(r) {
  return new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
}

function toSymbolKind(kind) {
  if (kind === 12) return vscode.SymbolKind.Function;
  if (kind === 23) return vscode.SymbolKind.Struct;
  if (kind === 10) return vscode.SymbolKind.Enum;
  if (kind === 11) return vscode.SymbolKind.Interface;
  if (kind === 14) return vscode.SymbolKind.Constant;
  return vscode.SymbolKind.Variable;
}

function toCompletionKind(kind) {
  if (kind === 3) return vscode.CompletionItemKind.Function;
  if (kind === 6) return vscode.CompletionItemKind.Variable;
  if (kind === 8) return vscode.CompletionItemKind.Interface;
  if (kind === 13) return vscode.CompletionItemKind.Enum;
  if (kind === 14) return vscode.CompletionItemKind.Keyword;
  if (kind === 21) return vscode.CompletionItemKind.Constant;
  if (kind === 22) return vscode.CompletionItemKind.Struct;
  return vscode.CompletionItemKind.Text;
}

function shellQuote(arg) {
  if (process.platform === "win32") {
    return `"${String(arg).replace(/"/g, '\\"')}"`;
  }
  return `'${String(arg).replace(/'/g, "'\\''")}'`;
}

function defaultBuildTarget() {
  if (process.platform === "win32") return "x86_64-windows-none";
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-macos-none" : "x86_64-darwin-none";
  }
  if (process.arch === "arm64") return "aarch64-linux-none";
  if (process.arch === "riscv64") return "riscv64-linux-none";
  return "x86_64-linux-none";
}

function runCommandInTerminal(title, bin, args, cwd, trailingRunBin) {
  const term = vscode.window.createTerminal({ name: title, cwd });
  term.show();
  const cmd = [shellQuote(bin), ...args.map(shellQuote)].join(" ");
  if (process.platform === "win32") {
    const psCmd = `& ${cmd}`;
    term.sendText(trailingRunBin ? `${psCmd}; if ($?) { & ${shellQuote(trailingRunBin)} }` : psCmd);
    return;
  }
  term.sendText(trailingRunBin ? `${cmd} && ${shellQuote(trailingRunBin)}` : cmd);
}

function registerLanguageProviders(client) {
  const selCrux = { language: "crux" };
  const selRxd = { language: "rxd" };

  return [
    vscode.languages.registerDocumentSymbolProvider(selCrux, {
      async provideDocumentSymbols(doc) {
        const res = await client.request("textDocument/documentSymbol", {
          textDocument: { uri: doc.uri.toString() }
        });
        if (!Array.isArray(res)) return [];
        return res.map((sym) => {
          const range = sym.range ? toRange(sym.range) : new vscode.Range(0, 0, 0, 1);
          const sel = sym.selectionRange ? toRange(sym.selectionRange) : range;
          return new vscode.DocumentSymbol(sym.name, "", toSymbolKind(sym.kind), range, sel);
        });
      }
    }),

    vscode.languages.registerHoverProvider(selCrux, {
      async provideHover(doc, pos) {
        const res = await client.request("textDocument/hover", {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character }
        });
        if (!res || !res.contents) return null;
        const text = typeof res.contents === "string" ? res.contents : res.contents.value;
        return new vscode.Hover(new vscode.MarkdownString(text));
      }
    }),

    vscode.languages.registerDefinitionProvider(selCrux, {
      async provideDefinition(doc, pos) {
        const res = await client.request("textDocument/definition", {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character }
        });
        if (!res || !res.uri || !res.range) return null;
        return new vscode.Location(vscode.Uri.parse(res.uri), toRange(res.range));
      }
    }),

    vscode.languages.registerCompletionItemProvider(selCrux, {
      async provideCompletionItems(doc, pos) {
        const res = await client.request("textDocument/completion", {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character }
        });
        if (!Array.isArray(res)) return [];
        return res.map((item) => new vscode.CompletionItem(item.label, toCompletionKind(item.kind)));
      }
    }, ".", "/", "[", "_"),

    vscode.languages.registerDocumentFormattingEditProvider(selCrux, {
      async provideDocumentFormattingEdits(doc) {
        const res = await client.request("textDocument/formatting", {
          textDocument: { uri: doc.uri.toString() },
          options: { tabSize: 4, insertSpaces: true }
        });
        if (!Array.isArray(res)) return [];
        return res.map((edit) => vscode.TextEdit.replace(toRange(edit.range), edit.newText));
      }
    }),

    vscode.languages.registerDocumentSemanticTokensProvider(selCrux, {
      async provideDocumentSemanticTokens(doc) {
        const res = await client.request("textDocument/semanticTokens/full", {
          textDocument: { uri: doc.uri.toString() }
        });
        if (!res || !Array.isArray(res.data) || res.data.length === 0) return null;
        return new vscode.SemanticTokens(new Uint32Array(res.data));
      }
    }, SEMANTIC_LEGEND),

    vscode.languages.registerCodeActionsProvider(selCrux, {
      async provideCodeActions(doc, range, ctx) {
        if (!ctx.diagnostics || ctx.diagnostics.length === 0) return [];
        const wireDiags = ctx.diagnostics.map((diag) => ({
          code: typeof diag.code === "string" ? diag.code : "",
          message: diag.message,
          data: { explainCode: diag._explainCode || "" }
        }));
        const res = await client.request("textDocument/codeAction", {
          textDocument: { uri: doc.uri.toString() },
          range: {
            start: { line: range.start.line, character: range.start.character },
            end: { line: range.end.line, character: range.end.character }
          },
          context: { diagnostics: wireDiags }
        });
        if (!Array.isArray(res)) return [];
        return res.map((item) => {
          const act = new vscode.CodeAction(item.title, vscode.CodeActionKind.QuickFix);
          if (item.command) {
            act.command = {
              title: item.command.title || item.title,
              command: item.command.command,
              arguments: item.command.arguments || []
            };
          }
          act.diagnostics = ctx.diagnostics;
          return act;
        });
      }
    }),

    vscode.languages.registerCodeLensProvider([selCrux, selRxd], {
      provideCodeLenses(doc) {
        if (!vscode.workspace.getConfiguration("crux").get("codeLens.enable", true)) {
          return [];
        }
        const lenses = [];
        if (doc.languageId === "crux") {
          const lines = doc.getText().split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (!/^\s*fn\s+main\s*\(/.test(lines[i])) continue;
            const pos = new vscode.Range(i, 0, i, 0);
            lenses.push(
              new vscode.CodeLens(pos, { title: "$(play) Build & Run", command: "crux.runFile" }),
              new vscode.CodeLens(pos, { title: "$(list-tree) Import Tree", command: "crux.summonTree" }),
              new vscode.CodeLens(pos, { title: "$(shield) Audit Capabilities", command: "crux.summonAudit" })
            );
            break;
          }
        } else if (path.basename(doc.fileName) === "crux.rxd") {
          const top = new vscode.Range(0, 0, 0, 0);
          lenses.push(
            new vscode.CodeLens(top, { title: "$(tools) Build", command: "crux.buildFile" }),
            new vscode.CodeLens(top, { title: "$(verified) Selfcheck", command: "crux.selfcheck" })
          );
        }
        return lenses;
      }
    }),

    vscode.tasks.registerTaskProvider("crux", {
      provideTasks() {
        const bin = locateCruxBinary() || "crux";
        const cwd = findProjectRoot(null);
        const outBin = path.join(os.tmpdir(), process.platform === "win32" ? "crux_app.exe" : "crux_app");
        const target = defaultBuildTarget();
        const specs = [
          ["build", ["build", "--release", `--target=${target}`, "-o", outBin, "main.rx"]],
          ["check", ["check", "main.rx"]],
          ["selfcheck", ["selfcheck"]],
          ["summon tree", ["summon", "tree", "main.rx"]],
          ["summon audit", ["summon", "audit", "main.rx"]]
        ];
        return specs.map(([label, args]) => new vscode.Task(
          { type: "crux", command: label, args },
          vscode.TaskScope.Workspace,
          `crux ${label}`,
          "crux",
          new vscode.ProcessExecution(bin, args, { cwd })
        ));
      },
      resolveTask(task) {
        return task;
      }
    })
  ];
}

function registerCommands(client, output) {
  const disposables = [];
  const runOut = path.join(os.tmpdir(), process.platform === "win32" ? "crux_run.exe" : "crux_run");
  const target = defaultBuildTarget();

  const fileCommands = [
    ["crux.runFile", "Crux Run", (f) => ["build", "--release", `--target=${target}`, "-o", runOut, f], runOut],
    ["crux.buildFile", "Crux Build", (f) => ["build", "--release", `--target=${target}`, "-o", runOut, f], null],
    ["crux.checkFile", "Crux Check", (f) => ["check", f], null],
    ["crux.summonTree", "Crux Import Tree", (f) => ["summon", "tree", f], null],
    ["crux.summonAudit", "Crux Capability Audit", (f) => ["summon", "audit", f], null],
    ["crux.summonConflicts", "Crux Import Conflicts", (f) => ["summon", "conflicts", f], null]
  ];

  for (const [id, title, buildArgs, runAfter] of fileCommands) {
    disposables.push(vscode.commands.registerCommand(id, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const bin = locateCruxBinary() || "crux";
      const cwd = findProjectRoot(editor.document);
      runCommandInTerminal(title, bin, buildArgs(editor.document.fileName), cwd, runAfter);
    }));
  }

  disposables.push(
    vscode.commands.registerCommand("crux.selfcheck", () => {
      const bin = locateCruxBinary() || "crux";
      const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
      runCommandInTerminal("Crux Selfcheck", bin, ["selfcheck"], findProjectRoot(doc), null);
    }),

    vscode.commands.registerCommand("crux.explainError", async (codeArg) => {
      const bin = locateCruxBinary();
      if (!bin) {
        vscode.window.showWarningMessage("crux binary not found; cannot run `crux explain`.");
        return;
      }
      const code = codeArg || await vscode.window.showInputBox({
        prompt: "Enter a Crux error category (e.g., syntax, type mismatch, capability denied, import conflict)",
        placeHolder: "type mismatch"
      });
      if (!code) return;

      cp.execFile(bin, ["explain", code], (_err, stdout, stderr) => {
        const text = (stdout || stderr || "").trim();
        output.appendLine(`\n=== Crux Help ===\n${text}`);
        output.show(true);
      });
    }),

    vscode.commands.registerCommand("crux.restartServer", () => {
      client.start();
      vscode.window.showInformationMessage("Crux language server restarted.");
    })
  );

  return disposables;
}

module.exports = { registerLanguageProviders, registerCommands };
