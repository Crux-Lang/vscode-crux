"use strict";

const cp = require("child_process");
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
  if (kind === 14) return vscode.SymbolKind.Constant;
  return vscode.SymbolKind.Variable;
}

function toCompletionKind(kind) {
  if (kind === 3) return vscode.CompletionItemKind.Function;
  if (kind === 22) return vscode.CompletionItemKind.Struct;
  if (kind === 13) return vscode.CompletionItemKind.Enum;
  if (kind === 21) return vscode.CompletionItemKind.Constant;
  if (kind === 14) return vscode.CompletionItemKind.Keyword;
  return vscode.CompletionItemKind.Text;
}

function runInTerminal(title, commandLine, cwd) {
  const term = vscode.window.createTerminal({ name: title, cwd });
  term.show();
  term.sendText(commandLine);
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
    }, ".", "_"),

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
      provideCodeActions(_doc, _range, ctx) {
        const actions = [];
        for (const diag of ctx.diagnostics) {
          if (typeof diag.code !== "string" || !diag.code) continue;
          const act = new vscode.CodeAction(`Crux: Explain ${diag.code}`, vscode.CodeActionKind.QuickFix);
          act.command = {
            title: `Explain ${diag.code}`,
            command: "crux.explainError",
            arguments: [diag.code]
          };
          act.diagnostics = [diag];
          actions.push(act);
        }
        return actions;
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
              new vscode.CodeLens(pos, { title: "$(play) Run", command: "crux.runFile" }),
              new vscode.CodeLens(pos, { title: "$(shield) Audit --os", command: "crux.auditOs" }),
              new vscode.CodeLens(pos, { title: "$(lock) Audit --boundaries", command: "crux.auditSecurity" })
            );
            break;
          }
        } else if (path.basename(doc.fileName) === "crux.rxd") {
          const top = new vscode.Range(0, 0, 0, 0);
          lenses.push(
            new vscode.CodeLens(top, { title: "$(tools) Build", command: "crux.buildWorkspace" }),
            new vscode.CodeLens(top, { title: "$(beaker) Test All", command: "crux.testWorkspace" }),
            new vscode.CodeLens(top, { title: "$(verified) Verify", command: "crux.verifySelfhost" })
          );
        }
        return lenses;
      }
    }),

    vscode.tasks.registerTaskProvider("crux", {
      provideTasks() {
        const bin = locateCruxBinary() || "crux";
        const cwd = findProjectRoot(null);
        const specs = [
          ["build", ["build", "crux.rxd"]],
          ["test", ["test", "crux.rxd"]],
          ["check", ["check", "--dead-code", "--ssa", "--manifest", "crux.rxd"]],
          ["verify", ["verify", "crux.rxd"]]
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
  const fileCommands = [
    ["crux.runFile", "Crux Run", (f) => `run "${f}"`],
    ["crux.auditOs", "Crux Audit --os", (f) => `audit --os "${f}"`],
    ["crux.auditSecurity", "Crux Audit --boundaries", (f) => `audit --boundaries "${f}"`],
    ["crux.auditAi", "Crux Audit --ai", (f) => `audit --ai "${f}"`]
  ];

  const workspaceCommands = [
    ["crux.buildWorkspace", "Crux Build", "build crux.rxd"],
    ["crux.testWorkspace", "Crux Test", "test crux.rxd"],
    ["crux.checkWorkspace", "Crux Check", "check --dead-code --ssa --manifest crux.rxd"],
    ["crux.verifySelfhost", "Crux Verify", "verify crux.rxd"]
  ];

  const disposables = [];

  for (const [id, title, buildArgs] of fileCommands) {
    disposables.push(vscode.commands.registerCommand(id, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const bin = locateCruxBinary() || "crux";
      const cwd = findProjectRoot(editor.document);
      runInTerminal(title, `"${bin}" ${buildArgs(editor.document.fileName)}`, cwd);
    }));
  }

  for (const [id, title, args] of workspaceCommands) {
    disposables.push(vscode.commands.registerCommand(id, () => {
      const bin = locateCruxBinary() || "crux";
      const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
      runInTerminal(title, `"${bin}" ${args}`, findProjectRoot(doc));
    }));
  }

  disposables.push(
    vscode.commands.registerCommand("crux.explainError", async (codeArg) => {
      const bin = locateCruxBinary();
      if (!bin) {
        vscode.window.showWarningMessage("crux binary not found; cannot run `crux explain`.");
        return;
      }
      const code = codeArg || await vscode.window.showInputBox({
        prompt: "Enter a Crux diagnostic code (e.g., E-OS-002, E-SEC-001, E-EOP-001)",
        placeHolder: "E-OS-002"
      });
      if (!code) return;

      cp.execFile(bin, ["explain", code], (_err, stdout, stderr) => {
        const text = (stdout || stderr || "").trim();
        output.appendLine(`\n=== crux explain ${code} ===\n${text}`);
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
