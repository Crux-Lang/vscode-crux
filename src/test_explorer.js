"use strict";

const cp = require("child_process");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { locateCruxBinary, findProjectRoot } = require("./binary");

/**
 * Populate VS Code's Test Explorer from the test cases listed in `crux.rxd`.
 */
function registerTestExplorer() {
  if (!vscode.tests || typeof vscode.tests.createTestController !== "function") {
    return null;
  }

  const controller = vscode.tests.createTestController("cruxTestController", "Crux Tests");

  const loadTests = () => {
    controller.items.replace([]);
    const cwd = findProjectRoot(null);
    const manifestPath = path.join(cwd, "crux.rxd");
    if (!fs.existsSync(manifestPath)) return;

    const text = fs.readFileSync(manifestPath, "utf8");
    const entryRe = /"(\d+):([^"]+)"/g;
    let match;
    while ((match = entryRe.exec(text)) !== null) {
      const modules = match[2].trim().split(/\s+/);
      const testFile = modules[modules.length - 1];
      const item = controller.createTestItem(
        testFile,
        testFile,
        vscode.Uri.file(path.join(cwd, testFile))
      );
      controller.items.add(item);
    }
  };

  loadTests();

  controller.createRunProfile("Run Crux Tests", vscode.TestRunProfileKind.Run, async (request) => {
    const run = controller.createTestRun(request);
    const bin = locateCruxBinary();
    const cwd = findProjectRoot(null);

    if (!bin) {
      run.end();
      return;
    }

    const combined = await new Promise((resolve) => {
      cp.execFile(bin, ["test", "crux.rxd"], { cwd }, (_err, stdout, stderr) => {
        resolve((stdout || "") + (stderr || ""));
      });
    });

    controller.items.forEach((item) => {
      if (combined.includes(`[PASS] ${item.id}`)) {
        run.passed(item);
      } else if (combined.includes("[FAIL]")) {
        run.failed(item, new vscode.TestMessage(combined));
      } else {
        run.skipped(item);
      }
    });

    run.end();
  }, true);

  return controller;
}

module.exports = { registerTestExplorer };
