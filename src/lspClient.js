"use strict";

const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { locateCruxBinary, findProjectRoot } = require("./binary");

/**
 * Minimal JSON-RPC 2.0 client talking to `crux lsp` over Content-Length
 * framed stdio. Diagnostic categories and capability labels come directly
 * from the compiler server so client and server never drift.
 */
class CruxLspClient {
  constructor(output, diagnostics, statusBar) {
    this.output = output;
    this.diagnostics = diagnostics;
    this.statusBar = statusBar;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.rxBuffer = Buffer.alloc(0);
    this.ready = false;
    this.binaryPath = null;
    this.watchedBinary = null;
    this.stopping = false;
    this.debounceTimers = new Map();
  }

  _watchBinary(binPath) {
    if (this.watchedBinary === binPath) return;
    if (this.watchedBinary) {
      fs.unwatchFile(this.watchedBinary);
      this.watchedBinary = null;
    }
    if (!binPath) return;
    this.watchedBinary = binPath;
    fs.watchFile(binPath, { interval: 1500 }, (curr, prev) => {
      if (curr.mtimeMs > 0 && curr.mtimeMs !== prev.mtimeMs) {
        this.output.appendLine("[crux] Detected rebuilt crux binary; restarting language server.");
        this.start();
      }
    });
  }

  start() {
    this.stop();

    const cfg = vscode.workspace.getConfiguration("crux");
    if (!cfg.get("enableLsp", true)) {
      this.statusBar.text = "$(symbol-misc) crux (LSP off)";
      this.statusBar.show();
      return false;
    }

    this.binaryPath = locateCruxBinary();
    if (!this.binaryPath) {
      this.statusBar.text = "$(warning) crux: not found";
      this.statusBar.tooltip = "Set crux.serverPath or add crux to PATH. Grammar highlighting remains active.";
      this.statusBar.show();
      this.output.appendLine("[crux] Could not locate crux binary; language server disabled.");
      return false;
    }

    const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
    const cwd = findProjectRoot(activeDoc);
    this._watchBinary(this.binaryPath);
    this.output.appendLine(`[crux] Starting ${this.binaryPath} lsp in ${cwd}`);

    this.proc = cp.spawn(this.binaryPath, ["lsp"], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.rxBuffer = Buffer.alloc(0);
    this.ready = false;

    this.proc.stdout.on("data", (chunk) => this._onData(chunk));
    this.proc.stderr.on("data", (chunk) => {
      this.output.append(`[crux lsp] ${chunk.toString("utf8")}`);
    });
    this.proc.on("exit", (code, signal) => this._onExit(code, signal));

    const rootUri = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
      ? vscode.workspace.workspaceFolders[0].uri.toString()
      : null;

    this.request("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: {}
    }).then((res) => {
      if (!res) return;
      this.ready = true;
      this.notify("initialized", {});

      const version = (res.serverInfo && res.serverInfo.version) || "";
      this.statusBar.text = version ? `$(zap) crux ${version}` : "$(zap) crux";
      this.statusBar.tooltip = `${this.binaryPath} (click to audit capabilities)`;
      this.statusBar.show();

      for (const doc of vscode.workspace.textDocuments) {
        if (doc.languageId === "crux") {
          this.didOpen(doc);
        }
      }
    });

    return true;
  }

  stop() {
    this.stopping = true;
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();

    if (this.proc) {
      try {
        this.notify("exit", {});
        this.proc.kill();
      } catch {
        // Ignore teardown errors if the process already exited.
      }
      this.proc = null;
    }

    for (const entry of this.pending.values()) {
      entry.resolve(null);
    }
    this.pending.clear();
    this.ready = false;
    this.stopping = false;
  }

  dispose() {
    this.stop();
    if (this.watchedBinary) {
      fs.unwatchFile(this.watchedBinary);
      this.watchedBinary = null;
    }
  }

  request(method, params) {
    return new Promise((resolve) => {
      if (!this.proc) {
        resolve(null);
        return;
      }

      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve(null);
        }
      }, 4000);

      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        }
      });

      if (!this._writeFrame({ jsonrpc: "2.0", id, method, params })) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  notify(method, params) {
    this._writeFrame({ jsonrpc: "2.0", method, params });
  }

  didOpen(doc) {
    if (doc.languageId !== "crux") return;
    if (!this.proc) this.start();
    this.notify("textDocument/didOpen", {
      textDocument: {
        uri: doc.uri.toString(),
        languageId: "crux",
        version: doc.version,
        text: doc.getText()
      }
    });
  }

  didChangeDebounced(doc) {
    if (doc.languageId !== "crux") return;
    const uri = doc.uri.toString();
    const existing = this.debounceTimers.get(uri);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.debounceTimers.delete(uri);
      if (!this.proc) this.start();
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: doc.version },
        contentChanges: [{ text: doc.getText() }]
      });
    }, 150);

    this.debounceTimers.set(uri, timer);
  }

  didSave(doc) {
    if (doc.languageId !== "crux" || !this.proc) return;
    this.notify("textDocument/didSave", {
      textDocument: { uri: doc.uri.toString() }
    });
  }

  didClose(doc) {
    if (doc.languageId !== "crux") return;
    this.diagnostics.delete(doc.uri);
    if (this.proc) {
      this.notify("textDocument/didClose", {
        textDocument: { uri: doc.uri.toString() }
      });
    }
  }

  _writeFrame(payload) {
    if (!this.proc || !this.proc.stdin.writable) {
      return false;
    }
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    this.proc.stdin.write(Buffer.concat([header, body]));
    return true;
  }

  _onData(chunk) {
    this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);

    while (true) {
      const headerEnd = this.rxBuffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;

      const header = this.rxBuffer.slice(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.rxBuffer = this.rxBuffer.slice(headerEnd + 4);
        continue;
      }

      const contentLength = parseInt(match[1], 10);
      const frameEnd = headerEnd + 4 + contentLength;
      if (this.rxBuffer.length < frameEnd) return;

      const raw = this.rxBuffer.slice(headerEnd + 4, frameEnd).toString("utf8");
      this.rxBuffer = this.rxBuffer.slice(frameEnd);

      try {
        this._handleMessage(JSON.parse(raw));
      } catch (err) {
        this.output.appendLine(`[crux] Failed to parse LSP message: ${err.message}`);
      }
    }
  }

  _handleMessage(msg) {
    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      entry.resolve(msg.error ? null : msg.result);
      return;
    }

    if (msg.method === "textDocument/publishDiagnostics" && msg.params) {
      const uri = vscode.Uri.parse(msg.params.uri);
      const list = (msg.params.diagnostics || []).map((d) => {
        const range = new vscode.Range(
          d.range.start.line,
          d.range.start.character,
          d.range.end.line,
          d.range.end.character
        );
        const sev = d.severity === 2
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Error;
        const diag = new vscode.Diagnostic(range, d.message, sev);
        diag.source = "Crux";
        if (typeof d.code === "string" && d.code) {
          diag.code = d.code;
        }
        diag._explainCode = (d.data && d.data.explainCode) || d.code || "";
        return diag;
      });
      this.diagnostics.set(uri, list);
      return;
    }

    if (msg.method === "crux/osCapabilities" && msg.params) {
      const show = vscode.workspace.getConfiguration("crux").get("statusBar.showCapabilities", true);
      if (!show) return;

      const caps = msg.params.capabilities || "core";
      const osCalls = msg.params.osCalls || 0;
      const rawCalls = msg.params.rawSyscalls || 0;
      const wxChecks = msg.params.wxChecks || 0;
      this.statusBar.text = `$(shield) crux: ${caps}`;
      this.statusBar.tooltip = `OS calls: ${osCalls} | Raw syscalls: ${rawCalls} | W^X checks: ${wxChecks}`;
      this.statusBar.show();
    }
  }

  _onExit(code, signal) {
    this.output.appendLine(`[crux] Language server exited (code=${code}, signal=${signal})`);
    for (const entry of this.pending.values()) {
      entry.resolve(null);
    }
    this.pending.clear();
    this.proc = null;
    this.ready = false;

    if (this.stopping || code === 0 || code === null) {
      return;
    }

    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document && editor.document.languageId === "crux" && this.binaryPath) {
      this._runFallbackCheck(editor.document);
    }

    setTimeout(() => {
      if (!this.proc) {
        this.start();
      }
    }, 300);
  }

  _runFallbackCheck(doc) {
    const tmpPath = path.join(os.tmpdir(), `crux_check_${process.pid}.rx`);
    try {
      fs.writeFileSync(tmpPath, doc.getText(), "utf8");
    } catch {
      return;
    }

    cp.execFile(
      this.binaryPath,
      ["check", "--json", tmpPath],
      { cwd: findProjectRoot(doc) },
      (_err, _stdout, stderr) => {
        try { fs.unlinkSync(tmpPath); } catch {}
        const found = [];
        for (const line of (stderr || "").split("\n")) {
          if (!line.trim().startsWith("{")) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed.severity !== "error") continue;
            const lineNum = Math.max(0, (parsed.line || 1) - 1);
            const colNum = Math.max(0, (parsed.col || 1) - 1);
            let msg = parsed.message || "Syntax error";
            if (msg.length > 0 && msg[0] >= "a" && msg[0] <= "z") {
              msg = msg[0].toUpperCase() + msg.slice(1);
            }
            if (parsed.help) {
              msg = `${msg} - ${parsed.help}`;
            }
            const diag = new vscode.Diagnostic(
              new vscode.Range(lineNum, colNum, lineNum, colNum + Math.max(1, parsed.span_len || 1)),
              msg,
              vscode.DiagnosticSeverity.Error
            );
            diag.source = "Crux";
            if (parsed.category) diag.code = parsed.category;
            diag._explainCode = parsed.code || "";
            found.push(diag);
          } catch {}
        }
        if (found.length > 0) {
          this.diagnostics.set(doc.uri, found);
        }
      }
    );
  }
}

module.exports = { CruxLspClient };
