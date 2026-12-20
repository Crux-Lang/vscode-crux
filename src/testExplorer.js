"use strict";

const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { locateCruxBinary, findProjectRoot } = require("./binary");

function discoverTestSuites(rootDir) {
  const candidates = [
    ["bootstrap", path.join(rootDir, "bootstrap", "tests", "run_all.rx")],
    ["compiler", path.join(rootDir, "compiler", "tests", "run_all.rx")],
    ["lib", path.join(rootDir, "lib", "tests", "run_all.rx")],
    ["tools", path.join(rootDir, "tools", "tests", "run_all.rx")],
    ["tests", path.join(rootDir, "tests", "run_all.rx")]
  ];
  return candidates.filter(([, filePath]) => fs.existsSync(filePath));
}

function runProcess(cmd, args, cwd) {
  return new Promise((resolve) => {
    cp.execFile(cmd, args, { cwd, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        output: (stdout || "") + (stderr || "")
      });
    });
  });
}

/**
 * Populate VS Code's Test Explorer from real Crux `tests/run_all.rx` entry points
 * and execute them via `crux build --release` (or `crux-boot compile` for bootstrap).
 */
function registerTestExplorer() {
  if (!vscode.tests || typeof vscode.tests.createTestController !== "function") {
    return null;
  }

  const controller = vscode.tests.createTestController("cruxTestController", "Crux Tests");

  const loadTests = () => {
    controller.items.replace([]);
    const cwd = findProjectRoot(null);
    for (const [suiteId, filePath] of discoverTestSuites(cwd)) {
      const rel = path.relative(cwd, filePath);
      const item = controller.createTestItem(suiteId, rel, vscode.Uri.file(filePath));
      controller.items.add(item);
    }
  };

  loadTests();

  controller.createRunProfile("Run Crux Tests", vscode.TestRunProfileKind.Run, async (request) => {
    const run = controller.createTestRun(request);
    const cruxBin = locateCruxBinary();
    const cwd = findProjectRoot(null);

    if (!cruxBin) {
      run.end();
      return;
    }

    const targets = [];
    if (request.include && request.include.length > 0) {
      for (const item of request.include) targets.push(item);
    } else {
      controller.items.forEach((item) => targets.push(item));
    }

    const bootBin = path.join(path.dirname(cruxBin), process.platform === "win32" ? "crux-boot.exe" : "crux-boot");

    for (const item of targets) {
      run.started(item);
      const outBin = path.join(os.tmpdir(), `crux_test_${item.id}_${process.pid}`);
      const isBootstrap = item.id === "bootstrap" && fs.existsSync(bootBin);
      const buildArgs = isBootstrap
        ? ["compile", "--target=x86_64-linux-none", outBin, item.uri.fsPath]
        : ["build", "--release", "-o", outBin, item.uri.fsPath];

      const buildRes = await runProcess(isBootstrap ? bootBin : cruxBin, buildArgs, cwd);
      if (buildRes.code !== 0) {
        run.failed(item, new vscode.TestMessage(buildRes.output || "Build failed"));
        try { fs.unlinkSync(outBin); } catch {}
        continue;
      }

      const runArgs = isBootstrap ? ["bootstrap", bootBin] : [];
      const execRes = await runProcess(outBin, runArgs, cwd);
      try { fs.unlinkSync(outBin); } catch {}

      if (execRes.code === 0) {
        run.passed(item);
      } else {
        run.failed(item, new vscode.TestMessage(execRes.output || `Exited with code ${execRes.code}`));
      }
    }

    run.end();
  }, true);

  return controller;
}

module.exports = { registerTestExplorer };
