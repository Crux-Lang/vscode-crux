"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the `crux` CLI binary across user config, workspace roots, common
 * home install locations, and PATH. Returns null if not found.
 */
function locateCruxBinary() {
  const cfg = vscode.workspace.getConfiguration("crux");
  const configured = (cfg.get("serverPath") || "").trim();
  const exe = process.platform === "win32" ? "crux.exe" : "crux";

  if (configured && isFile(configured)) {
    return configured;
  }

  for (const folder of vscode.workspace.workspaceFolders || []) {
    const root = folder.uri.fsPath;
    const candidates = [
      path.join(root, "bin", exe),
      path.join(root, "crux", "bin", exe),
      path.join(root, "..", "crux", "bin", exe)
    ];
    for (const candidate of candidates) {
      if (isFile(candidate)) {
        return candidate;
      }
    }
  }

  const homeCandidates = [
    path.join(os.homedir(), ".crux", "bin", exe),
    path.join(os.homedir(), ".local", "bin", exe)
  ];
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    homeCandidates.unshift(path.join(process.env.LOCALAPPDATA, "crux", "bin", exe));
  }
  for (const candidate of homeCandidates) {
    if (isFile(candidate)) {
      return candidate;
    }
  }

  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    if (isFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Walk upward from the active document (or workspace folders) to locate the
 * nearest directory containing `crux.rxd`.
 */
function findProjectRoot(doc) {
  if (doc && doc.uri && doc.uri.scheme === "file") {
    let dir = path.dirname(doc.uri.fsPath);
    for (let depth = 0; depth < 8; depth++) {
      if (fs.existsSync(path.join(dir, "crux.rxd"))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    const root = folder.uri.fsPath;
    if (fs.existsSync(path.join(root, "crux.rxd"))) {
      return root;
    }
    const nested = path.join(root, "crux");
    if (fs.existsSync(path.join(nested, "crux.rxd"))) {
      return nested;
    }
  }

  return folders.length > 0 ? folders[0].uri.fsPath : process.cwd();
}

module.exports = { locateCruxBinary, findProjectRoot };
