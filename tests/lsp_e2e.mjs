#!/usr/bin/env node
// Validate extension grammars/configs/snippets and run E2E checks against `crux lsp`.

import assert from "assert";
import cp from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..");
const DEFAULT_CRUX_ROOT = path.resolve(EXT_DIR, "..", "crux");
const CRUX_BIN = process.env.CRUX_BIN || path.join(DEFAULT_CRUX_ROOT, "bin", "crux");
const CRUX_CWD = fs.existsSync(DEFAULT_CRUX_ROOT) ? DEFAULT_CRUX_ROOT : EXT_DIR;

const HARD_KEYWORDS = [
  "let", "mut", "const", "fn", "return", "if", "else", "while", "break", "continue",
  "true", "false", "and", "or", "not", "unchecked", "pass", "struct", "enum", "spec",
  "alias", "extent", "share", "summon", "as", "when", "for", "of", "with",
  "after", "spawn", "bake", "fail", "catch", "panic", "none", "secret", "taint"
];

function checkRegexes(node) {
  if (!node || typeof node !== "object") return;
  for (const key of ["match", "begin", "end"]) {
    if (typeof node[key] === "string") {
      new RegExp(node[key]);
    }
  }
  for (const val of Object.values(node)) {
    checkRegexes(val);
  }
}

// 1. Validate static extension JSON files and TextMate keyword coverage.
const pkg = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "package.json"), "utf8"));
const cruxTm = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "syntaxes/crux.tmLanguage.json"), "utf8"));
const rxdTm = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "syntaxes/rxd.tmLanguage.json"), "utf8"));
JSON.parse(fs.readFileSync(path.join(EXT_DIR, "language-configuration/crux.language-configuration.json"), "utf8"));
JSON.parse(fs.readFileSync(path.join(EXT_DIR, "language-configuration/rxd.language-configuration.json"), "utf8"));
JSON.parse(fs.readFileSync(path.join(EXT_DIR, "snippets/crux.code-snippets"), "utf8"));
JSON.parse(fs.readFileSync(path.join(EXT_DIR, "snippets/rxd.code-snippets"), "utf8"));

assert.strictEqual(pkg.contributes.languages[0].id, "crux");
assert(pkg.contributes.languages[0].extensions.includes(".rx"));
assert.strictEqual(pkg.contributes.languages[1].id, "rxd");
assert(pkg.contributes.languages[1].extensions.includes(".rxd"));
for (const lang of pkg.contributes.languages) {
  assert(fs.existsSync(path.join(EXT_DIR, lang.icon.light)), `Missing light icon: ${lang.icon.light}`);
  assert(fs.existsSync(path.join(EXT_DIR, lang.icon.dark)), `Missing dark icon: ${lang.icon.dark}`);
}
assert(Array.isArray(pkg.contributes.iconThemes) && pkg.contributes.iconThemes.length >= 1, "Missing iconThemes");
for (const theme of pkg.contributes.iconThemes) {
  const themePath = path.join(EXT_DIR, theme.path);
  assert(fs.existsSync(themePath), `Missing iconTheme file: ${theme.path}`);
  const themeJson = JSON.parse(fs.readFileSync(themePath, "utf8"));
  const themeDir = path.dirname(themePath);
  for (const def of Object.values(themeJson.iconDefinitions || {})) {
    assert(fs.existsSync(path.resolve(themeDir, def.iconPath)), `Missing theme icon asset: ${def.iconPath}`);
  }
}
assert(fs.existsSync(path.join(EXT_DIR, pkg.main)), `Missing entry file: ${pkg.main}`);
assert(fs.existsSync(path.join(EXT_DIR, pkg.browser)), `Missing browser entry: ${pkg.browser}`);

const kwPatterns = cruxTm.repository.keywords.patterns.map((p) => new RegExp(p.match));
for (const kw of HARD_KEYWORDS) {
  assert(kwPatterns.some((re) => re.test(kw)), `Missing keyword in crux.tmLanguage.json: ${kw}`);
}
checkRegexes(cruxTm);
checkRegexes(rxdTm);
console.log(`[PASS] Grammars, configs, snippets, and all ${HARD_KEYWORDS.length} keywords validated.`);

// 2. Live JSON-RPC 2.0 E2E checks against `crux lsp`.
if (!fs.existsSync(CRUX_BIN)) {
  throw new Error(`crux binary not found at ${CRUX_BIN}; set CRUX_BIN=/path/to/crux`);
}

const proc = cp.spawn(CRUX_BIN, ["lsp"], {
  cwd: CRUX_CWD,
  stdio: ["pipe", "pipe", "pipe"]
});

let rxBuf = Buffer.alloc(0);
const inbox = [];
const waiters = [];

proc.stdout.on("data", (chunk) => {
  rxBuf = Buffer.concat([rxBuf, chunk]);
  while (true) {
    const sep = rxBuf.indexOf("\r\n\r\n");
    if (sep < 0) break;
    const hdr = rxBuf.slice(0, sep).toString("ascii");
    const m = /Content-Length:\s*(\d+)/i.exec(hdr);
    if (!m) {
      rxBuf = rxBuf.slice(sep + 4);
      continue;
    }
    const len = parseInt(m[1], 10);
    if (rxBuf.length < sep + 4 + len) break;
    const raw = rxBuf.slice(sep + 4, sep + 4 + len).toString("utf8");
    rxBuf = rxBuf.slice(sep + 4 + len);
    const msg = JSON.parse(raw);

    const waiterIdx = waiters.findIndex((w) => w.pred(msg));
    if (waiterIdx >= 0) {
      const w = waiters.splice(waiterIdx, 1)[0];
      w.resolve(msg);
    } else {
      inbox.push(msg);
    }
  }
});

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
  proc.stdin.write(body);
}

function waitFor(pred, label) {
  const idx = inbox.findIndex(pred);
  if (idx >= 0) {
    return Promise.resolve(inbox.splice(idx, 1)[0]);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${label}`)), 5000);
    waiters.push({
      pred,
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      }
    });
  });
}

(async () => {
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { processId: process.pid, rootUri: null, capabilities: {} }
  });
  const initRes = await waitFor((m) => m.id === 1, "initialize");
  assert.strictEqual(initRes.result.serverInfo.version, "1.8.0");
  assert.strictEqual(initRes.result.capabilities.documentFormattingProvider, true);
  assert(initRes.result.capabilities.semanticTokensProvider.legend.tokenModifiers.includes("secret"));
  assert(initRes.result.capabilities.semanticTokensProvider.legend.tokenModifiers.includes("osContract"));
  send({ jsonrpc: "2.0", method: "initialized", params: {} });

  const uri = "file:///tmp/crux_lsp_e2e_test.rx";
  const goodSrc = [
    "const MAGIC: i64 = 42",
    "mut g_val: i64 = 1",
    "struct Vec2 { x: i64, y: i64 }",
    "enum Mode { Fast, Safe }",
    "bake fn double_it(v: i64) -> i64 {",
    "\treturn v * 2   ",
    "}",
    "fn os_open(p: i64, f: i64, m: i64) -> i64 { return 0 }",
    "fn main() -> i64 {",
    "    let s: i64 = \"{\\\"text\\\":1}\"",
    "    let k: secret i64 = 9",
    "    let r_open: i64 = os_open(0, 1, 0)",
    "    return double_it(MAGIC) + g_val + release_secret(k) + r_open + s - s",
    "}"
  ].join("\n");

  send({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "crux", version: 1, text: goodSrc } }
  });
  const d1 = await waitFor((m) => m.method === "textDocument/publishDiagnostics", "didOpen diags");
  assert.strictEqual(d1.params.diagnostics.length, 0);
  const cap1 = await waitFor((m) => m.method === "crux/osCapabilities", "crux/osCapabilities");
  assert((cap1.params.mask & 4) !== 0);

  send({ jsonrpc: "2.0", id: 2, method: "textDocument/documentSymbol", params: { textDocument: { uri } } });
  const symRes = await waitFor((m) => m.id === 2, "documentSymbol");
  const names = symRes.result.map((s) => s.name);
  for (const want of ["double_it", "main", "Vec2", "Mode", "MAGIC", "g_val"]) {
    assert(names.includes(want), `Missing documentSymbol ${want}`);
  }
  for (const sym of symRes.result) {
    assert(sym.range && sym.selectionRange && typeof sym.range.start.line === "number");
  }

  send({ jsonrpc: "2.0", id: 3, method: "textDocument/hover", params: { textDocument: { uri }, position: { line: 12, character: 14 } } });
  const hovRes = await waitFor((m) => m.id === 3, "hover");
  assert(hovRes.result && hovRes.result.contents.value.includes("bake fn double_it(v: i64) -> i64"));

  send({ jsonrpc: "2.0", id: 4, method: "textDocument/definition", params: { textDocument: { uri }, position: { line: 12, character: 14 } } });
  const defRes = await waitFor((m) => m.id === 4, "definition");
  assert.strictEqual(defRes.result.range.start.line, 4);

  send({ jsonrpc: "2.0", id: 5, method: "textDocument/completion", params: { textDocument: { uri }, position: { line: 12, character: 4 } } });
  const cmpRes = await waitFor((m) => m.id === 5, "completion");
  const cmpLabels = new Set(cmpRes.result.map((c) => c.label));
  for (const kw of HARD_KEYWORDS) {
    assert(cmpLabels.has(kw), `Missing completion keyword ${kw}`);
  }
  assert(cmpLabels.has("double_it") && cmpLabels.has("Vec2") && cmpLabels.has("Mode"));

  send({ jsonrpc: "2.0", id: 6, method: "textDocument/formatting", params: { textDocument: { uri }, options: { tabSize: 4, insertSpaces: true } } });
  const fmtRes = await waitFor((m) => m.id === 6, "formatting");
  assert(fmtRes.result.length === 1 && fmtRes.result[0].newText.includes("    return v * 2\n") && !fmtRes.result[0].newText.includes("\t"));

  send({ jsonrpc: "2.0", id: 7, method: "textDocument/semanticTokens/full", params: { textDocument: { uri } } });
  const semRes = await waitFor((m) => m.id === 7, "semanticTokens");
  assert(semRes.result.data.length > 0 && semRes.result.data.length % 5 === 0);
  let modsSeen = 0;
  for (let i = 4; i < semRes.result.data.length; i += 5) {
    modsSeen |= semRes.result.data[i];
  }
  assert((modsSeen & 4) !== 0);
  assert((modsSeen & 32) !== 0);
  assert((modsSeen & 64) !== 0);

  const badSrc = "fn main() -> i64 {\n    os_zero_abi_scope_begin()\n    unchecked { syscall(1, 1, 0, 0) }\n    os_zero_abi_scope_end()\n    return 0\n}\n";
  send({
    jsonrpc: "2.0",
    method: "textDocument/didChange",
    params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: badSrc }] }
  });
  const d2 = await waitFor((m) => m.method === "textDocument/publishDiagnostics", "E-OS-002 diag");
  assert(d2.params.diagnostics.length >= 1 && d2.params.diagnostics[0].code === "E-OS-002");

  send({
    jsonrpc: "2.0",
    id: 8,
    method: "textDocument/codeAction",
    params: { textDocument: { uri }, context: { diagnostics: d2.params.diagnostics } }
  });
  const actRes = await waitFor((m) => m.id === 8, "codeAction");
  assert(actRes.result.length === 1 && actRes.result[0].title.includes("E-OS-002"));

  send({
    jsonrpc: "2.0",
    method: "textDocument/didChange",
    params: { textDocument: { uri, version: 3 }, contentChanges: [{ text: "fn main() -> i64 {\n    let s = \"unterminated\n    return 0\n}\n" }] }
  });
  const d3 = await waitFor((m) => m.method === "textDocument/publishDiagnostics", "syntax precheck");
  assert(d3.params.diagnostics.length === 1 && d3.params.diagnostics[0].message.includes("unterminated string"));

  for (let i = 0; i < 50; i++) {
    send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri, version: 10 + i }, contentChanges: [{ text: `fn main() -> i64 { return ${i} }\n` }] }
    });
    const dn = await waitFor((m) => m.method === "textDocument/publishDiagnostics", `edit ${i}`);
    assert.strictEqual(dn.params.diagnostics.length, 0);
  }

  send({ jsonrpc: "2.0", id: 99, method: "textDocument/unknownTestMethod", params: {} });
  const unkRes = await waitFor((m) => m.id === 99, "unknown method");
  assert.strictEqual(unkRes.error.code, -32601);

  send({ jsonrpc: "2.0", id: 100, method: "shutdown", params: null });
  await waitFor((m) => m.id === 100, "shutdown");
  send({ jsonrpc: "2.0", method: "exit", params: null });

  const exitCode = await new Promise((resolve) => proc.on("exit", resolve));
  assert.strictEqual(exitCode, 0);
  console.log("[PASS] Live crux lsp E2E passed (14/14 checks).");
})().catch((err) => {
  console.error("FAIL:", err);
  proc.kill();
  process.exit(1);
});
