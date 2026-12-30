#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
柠萌转译 · 飞牛 fpk 版服务端
零第三方依赖（Python 3 标准库）：静态托管 + COOP/COEP + .md 文件读写 + 模型管理与导入
API 与 fnos/server.js 完全一致，前端无需改动。
"""
import os
import re
import sys
import json
import mimetypes
from urllib.parse import urlparse, unquote, parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(HERE, "web")
PKGVAR = os.environ.get("TRIM_PKGVAR") or os.path.join(HERE, "var")
CONFIG_FILE = os.path.join(PKGVAR, "config.json")
PORT = int(os.environ.get("TRIM_SERVICE_PORT") or os.environ.get("PORT") or "8901")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".gz": "application/gzip",
    ".tzf": "application/octet-stream",
    ".onnx": "application/octet-stream",
    ".bin": "application/octet-stream",
    ".tpar": "application/octet-stream",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".md": "text/markdown; charset=utf-8",
}

HEADERS = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "cross-origin",
}


def load_config():
    cfg = {}
    try:
        with open(CONFIG_FILE, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        pass
    base = cfg.get("baseDir")
    if not base or not os.path.isdir(base):
        base = os.environ.get("DATA_DIR") or os.path.join(PKGVAR, "data")
    try:
        os.makedirs(base, exist_ok=True)
        os.makedirs(os.path.join(base, "models"), exist_ok=True)
    except Exception as e:
        print("无法创建存储目录:", base, e, file=sys.stderr)
    cfg["baseDir"] = base
    return cfg


def save_config(cfg):
    os.makedirs(PKGVAR, exist_ok=True)
    with open(CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


config = load_config()


def safe_name(n):
    n = os.path.basename(str(n or ""))
    return re.sub(r'[\\/:*?"<>|]', "_", n).lstrip(".")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # 精简日志，避免刷屏
        pass

    def send_bytes(self, code, body, ctype="text/plain; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in HEADERS.items():
            self.send_header(k, v)
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_file(self, fp, ctype):
        size = os.path.getsize(fp)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        for k, v in HEADERS.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(fp, "rb") as f:
            while True:
                chunk = f.read(256 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def send_json(self, obj):
        self.send_bytes(200, json.dumps(obj, ensure_ascii=False), "application/json; charset=utf-8")

    def read_body(self):
        n = int(self.headers.get("Content-Length") or "0")
        return self.rfile.read(n) if n > 0 else b""

    def do_HEAD(self):
        self.handle_req()

    def do_GET(self):
        self.handle_req()

    def do_POST(self):
        self.handle_req()

    def do_DELETE(self):
        self.handle_req()

    def handle_req(self):
        try:
            u = urlparse(self.path)
            pathname = unquote(u.path)
            qs = parse_qs(u.query)

            # ---- 健康检查（fpk cmd/main 启动探测）----
            if pathname == "/api/health":
                return self.send_json({"ok": True, "app": "柠萌转译"})

            # ---- API ----
            if pathname == "/api/info":
                return self.send_json({"baseDir": config["baseDir"], "kind": "fnos", "app": "柠萌转译"})

            if pathname == "/api/config" and self.command == "POST":
                body = json.loads(self.read_body().decode("utf-8") or "{}")
                if body.get("baseDir"):
                    d = body["baseDir"]
                    os.makedirs(d, exist_ok=True)
                    config["baseDir"] = d
                    os.makedirs(os.path.join(d, "models"), exist_ok=True)
                    save_config(config)
                return self.send_json({"ok": True, "baseDir": config["baseDir"]})

            if pathname == "/api/files" and self.command == "GET":
                files = []
                for f in sorted(os.listdir(config["baseDir"])):
                    if f.lower().endswith(".md"):
                        fp = os.path.join(config["baseDir"], f)
                        if os.path.isfile(fp):
                            files.append({"name": f, "size": os.path.getsize(fp)})
                return self.send_json({"files": files})

            if pathname.startswith("/api/files/"):
                name = safe_name(pathname[len("/api/files/"):])
                fp = os.path.join(config["baseDir"], name)
                if self.command == "GET":
                    if not os.path.isfile(fp):
                        return self.send_bytes(404, "not found")
                    return self.send_file(fp, "text/plain; charset=utf-8")
                if self.command == "POST":
                    with open(fp, "wb") as f:
                        f.write(self.read_body())
                    return self.send_json({"ok": True})
                if self.command == "DELETE":
                    if os.path.isfile(fp):
                        os.remove(fp)
                    return self.send_json({"ok": True})

            if pathname == "/api/models" and self.command == "POST":
                name = safe_name((qs.get("name") or ["model.gz"])[0])
                mdir = os.path.join(config["baseDir"], "models")
                os.makedirs(mdir, exist_ok=True)
                with open(os.path.join(mdir, name), "wb") as f:
                    f.write(self.read_body())
                return self.send_json({"ok": True, "name": name})

            # ---- 模型文件：优先用户数据目录，其次内置目录 ----
            if pathname.startswith("/models/"):
                name = safe_name(pathname[len("/models/"):])
                user_fp = os.path.join(config["baseDir"], "models", name)
                builtin_fp = os.path.join(WEB_DIR, "models", name)
                fp = user_fp if os.path.isfile(user_fp) else (builtin_fp if os.path.isfile(builtin_fp) else None)
                if not fp:
                    return self.send_bytes(404, "model not found: " + name)
                ext = os.path.splitext(name)[1].lower()
                return self.send_file(fp, MIME.get(ext, "application/octet-stream"))

            # ---- 静态资源 ----
            rel = "index.html" if pathname == "/" else pathname.lstrip("/")
            fp = os.path.abspath(os.path.join(WEB_DIR, rel))
            if not fp.startswith(os.path.abspath(WEB_DIR)):
                return self.send_bytes(403, "forbidden")
            if not os.path.isfile(fp):
                return self.send_bytes(404, "not found")
            ext = os.path.splitext(fp)[1].lower()
            return self.send_file(fp, MIME.get(ext) or mimetypes.guess_type(fp)[0] or "application/octet-stream")
        except Exception as e:
            print("请求处理异常:", repr(e), file=sys.stderr)
            try:
                self.send_bytes(500, "error: " + str(e))
            except Exception:
                pass


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print("柠萌转译已启动: http://localhost:%d" % PORT, flush=True)
    print("存储目录:", config["baseDir"], flush=True)
    srv.serve_forever()
