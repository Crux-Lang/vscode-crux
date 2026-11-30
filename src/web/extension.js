"use strict";

const vscode = require("vscode");

// Browser extension host entry for vscode.dev and github.dev.
// Grammars, snippets, and language configs remain active declaratively.
function activate(context) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.text = "$(zap) Crux (Web)";
  item.tooltip = "Crux syntax and snippet support active";
  item.show();
  context.subscriptions.push(item);
}

function deactivate() {}

module.exports = { activate, deactivate };
