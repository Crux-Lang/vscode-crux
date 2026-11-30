"use strict";

const vscode = require("vscode");
const { CruxLspClient } = require("./lsp_client");
const { registerLanguageProviders, registerCommands } = require("./providers");
const { registerTestExplorer } = require("./test_explorer");

function activate(context) {
  const output = vscode.window.createOutputChannel("Crux");
  const diagnostics = vscode.languages.createDiagnosticCollection("crux");
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "crux.auditOs";

  const client = new CruxLspClient(output, diagnostics, statusBar);
  client.start();

  context.subscriptions.push(
    output,
    diagnostics,
    statusBar,
    vscode.workspace.onDidOpenTextDocument((doc) => client.didOpen(doc)),
    vscode.workspace.onDidChangeTextDocument((ev) => client.didChangeDebounced(ev.document)),
    vscode.workspace.onDidSaveTextDocument((doc) => client.didSave(doc)),
    vscode.workspace.onDidCloseTextDocument((doc) => client.didClose(doc)),
    ...registerLanguageProviders(client),
    ...registerCommands(client, output),
    { dispose: () => client.stop() }
  );

  const testController = registerTestExplorer();
  if (testController) {
    context.subscriptions.push(testController);
  }
}

function deactivate() {}

module.exports = { activate, deactivate };
