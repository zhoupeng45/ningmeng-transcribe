/*
 * 柠萌转译 · 飞牛版服务端
 * 零第三方依赖（Node 18+）：静态托管 + COOP/COEP + .md 文件读写 + 模型文件管理与导入
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const WEB_DIR = path.join(__dirname, "..", "web");
const CONFIG_FILE = path.join(__dirname, "config.json");
const PORT = Number(process.env.PORT || 8080);

// 读取/保存存储目录配置
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch (_) {}
  if (!cfg.baseDir || !fs.existsSync(cfg.baseDir)) {
    cfg.baseDir = process.env.DATA_DIR || path.join(__dirname, "data");
  }
  try { fs.mkdirSync(cfg.baseDir, { recursive: true }); } catch (e) {
    console.error("无法创建存储目录:", cfg.baseDir, e.message);
  }
  try { fs.mkdirSync(path.join(cfg.baseDir, "models"), { recursive: true }); } catch (_) {}
  return cfg;
}
function saveConfig(cfg) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2)); }
let config = loadConfig();

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm", ".gz": "application/gzip", ".tzf": "application/octet-stream",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".md": "text/markdown; charset=utf-8"
};
function send(res, code, body, type) {
  res.writeHead(code, {
    "Content-Type": type || "text/plain; charset=utf-8",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "cross-origin"
  });
  res.end(body);
}
function json(res, obj) { send(res, 200, JSON.stringify(obj), "application/json; charset=utf-8"); }
function safeName(n) {
  n = path.basename(String(n || ""));
  return n.replace(/[\\/:*?"<>|]/g, "_");
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(u.pathname);

    // ---- API ----
    if (pathname === "/api/info") {
      return json(res, { baseDir: config.baseDir, kind: "fnos", app: "柠萌转译" });
    }
    if (pathname === "/api/config" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      if (body.baseDir) {
        fs.mkdirSync(body.baseDir, { recursive: true });
        config.baseDir = body.baseDir;
        saveConfig(config);
      }
      return json(res, { ok: true, baseDir: config.baseDir });
    }
    if (pathname === "/api/files" && req.method === "GET") {
      const files = fs.readdirSync(config.baseDir)
        .filter(f => f.toLowerCase().endsWith(".md"))
        .map(f => ({ name: f, size: fs.statSync(path.join(config.baseDir, f)).size }));
      return json(res, { files });
    }
    if (pathname.startsWith("/api/files/")) {
      const name = safeName(pathname.slice("/api/files/".length));
      const fp = path.join(config.baseDir, name);
      if (req.method === "GET") {
        if (!fs.existsSync(fp)) return send(res, 404, "not found");
        return send(res, 200, fs.readFileSync(fp), "text/plain; charset=utf-8");
      }
      if (req.method === "POST") {
        fs.writeFileSync(fp, await readBody(req));
        return json(res, { ok: true });
      }
      if (req.method === "DELETE") {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
        return json(res, { ok: true });
      }
    }
    if (pathname === "/api/models" && req.method === "POST") {
      // 接收原始二进制模型流（前端 multipart 或 raw 均可，这里兼容 raw）
      const buf = await readBody(req);
      const name = safeName(u.searchParams.get("name") || "model.gz");
      fs.writeFileSync(path.join(config.baseDir, "models", name), buf);
      return json(res, { ok: true, name });
    }

    // ---- 模型文件：优先用户数据目录，其次内置目录 ----
    if (pathname.startsWith("/models/")) {
      const name = safeName(pathname.slice("/models/".length));
      const userFp = path.join(config.baseDir, "models", name);
      const builtinFp = path.join(WEB_DIR, "models", name);
      const fp = fs.existsSync(userFp) ? userFp
        : (fs.existsSync(builtinFp) ? builtinFp : null);
      if (!fp) return send(res, 404, "model not found: " + name);
      return send(res, 200, fs.readFileSync(fp), MIME[path.extname(name)] || "application/octet-stream");
    }

    // ---- 静态资源 ----
    let rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const fp = path.resolve(WEB_DIR, rel);
    if (!fp.startsWith(WEB_DIR)) return send(res, 403, "forbidden");
    if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) return send(res, 404, "not found");
    send(res, 200, fs.readFileSync(fp), MIME[path.extname(fp)] || "application/octet-stream");
  } catch (e) {
    console.error(e);
    send(res, 500, "error: " + e.message);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("柠萌转译已启动: http://localhost:" + PORT);
  console.log("存储目录:", config.baseDir);
});
