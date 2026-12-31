#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
柠檬转译 · 飞牛 fpk 版服务端
零第三方依赖（Python 3 标准库）：静态托管 + .md 文件读写 + 模型管理与导入
同时监听 TCP 端口（桌面/健康检查）与飞牛统一网关 Unix Socket app.sock（应用内嵌窗口）。
"""
import os
import re
import sys
import ssl
import json
import socket
import threading
import mimetypes
from urllib.parse import urlparse, unquote, parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(HERE, "web")
PKGVAR = os.environ.get("TRIM_PKGVAR") or os.path.join(HERE, "var")
APPDEST = os.environ.get("TRIM_APPDEST") or os.path.dirname(HERE)
CONFIG_FILE = os.path.join(PKGVAR, "config.json")
PORT = int(os.environ.get("TRIM_SERVICE_PORT") or os.environ.get("PORT") or "8901")
HTTPS_PORT = int(os.environ.get("TRIM_HTTPS_PORT") or "8902")
TLS_DIR = os.path.join(HERE, "tls")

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

# 仅 TCP 直连（桌面浏览器）发送 COOP/COEP 以启用多线程 WASM；
# 飞牛统一网关 iframe 下不能发 COEP，否则内嵌窗口白屏（引擎会自动回退单线程）。
ISOLATION_HEADERS = {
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
    base = cfg.get("baseDir") if cfg.get("userChosen") else None
    if not base or not os.path.isdir(base):
        # 安装向导选定的目录（由 cmd/main 透传）优先于默认目录
        base = (
            os.environ.get("TRIM_WIZARD_DIR")
            or os.environ.get("wizard_storage_dir")
            or os.environ.get("DATA_DIR")
            or cfg.get("baseDir")
            or os.path.join(PKGVAR, "data")
        )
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
        pass

    @property
    def is_gateway(self):
        return bool(getattr(self.server, "gateway", False))

    def extra_headers(self):
        # 网关 iframe 不发 COEP，避免飞牛内嵌窗口白屏
        return {} if self.is_gateway else ISOLATION_HEADERS

    def send_bytes(self, code, body, ctype="text/plain; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in self.extra_headers().items():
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
        for k, v in self.extra_headers().items():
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

    def strip_gateway(self, path):
        """统一网关转发会保留 /app/<appname> 前缀，路由匹配前剥离。"""
        m = re.match(r"^/app/[^/]+(?:/|$)", path)
        if m:
            rest = path[m.end():]
            if not rest.startswith("/"):
                rest = "/" + rest
            return rest or "/"
        return path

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
            pathname = self.strip_gateway(unquote(u.path))
            qs = parse_qs(u.query)

            # ---- 健康检查（fpk cmd/main 启动探测）----
            if pathname == "/api/health":
                return self.send_json({"ok": True, "app": "柠檬转译"})

            # ---- API ----
            if pathname == "/api/info":
                return self.send_json({"baseDir": config["baseDir"], "kind": "fnos", "app": "柠檬转译"})

            if pathname == "/api/config" and self.command == "POST":
                body = json.loads(self.read_body().decode("utf-8") or "{}")
                if body.get("baseDir"):
                    d = body["baseDir"]
                    os.makedirs(d, exist_ok=True)
                    config["baseDir"] = d
                    config["userChosen"] = True
                    os.makedirs(os.path.join(d, "models"), exist_ok=True)
                    save_config(config)
                return self.send_json({"ok": True, "baseDir": config["baseDir"]})

            # 列出可选择的根目录（/vol1、/vol2 …），供设置页切换存储位置
            if pathname == "/api/dirs":
                # 扫描 /vol1 /vol2 ... 下的一级目录作为候选
                candidates = []
                try:
                    for r in sorted(os.listdir("/")):
                        if re.match(r"^vol\d+$", r):
                            rp = os.path.join("/", r)
                            if os.path.isdir(rp):
                                candidates.append(rp)
                                for sub in sorted(os.listdir(rp)):
                                    sp = os.path.join(rp, sub)
                                    if os.path.isdir(sp) and not sub.startswith("."):
                                        candidates.append(sp)
                except Exception:
                    pass
                return self.send_json({"dirs": candidates, "baseDir": config["baseDir"]})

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

            if pathname.startswith("/api/audio/"):
                # 二进制录音 / 同名 .md 写入与回读：<baseDir>/录音/YYYY-MM-DD/HHMMSS.wav
                rel = unquote(pathname[len("/api/audio/"):]).strip("/")
                segs = rel.split("/")
                if (not rel or any(s in ("", ".", "..") for s in segs) or "\\" in rel
                        or not rel.lower().endswith((".wav", ".md"))
                        or not re.match(r"^[0-9A-Za-z_\u4e00-\u9fff.\-/ ]+$", rel)):
                    return self.send_bytes(400, "bad path")
                root = os.path.abspath(config["baseDir"])
                fp = os.path.abspath(os.path.join(root, rel))
                if not fp.startswith(root + os.sep):
                    return self.send_bytes(403, "forbidden")
                if self.command == "POST":
                    os.makedirs(os.path.dirname(fp), exist_ok=True)
                    with open(fp, "wb") as f:
                        f.write(self.read_body())
                    return self.send_json({"ok": True, "path": rel})
                if self.command == "GET":
                    if not os.path.isfile(fp):
                        return self.send_bytes(404, "not found")
                    ctype = "audio/wav" if fp.lower().endswith(".wav") else "text/plain; charset=utf-8"
                    return self.send_file(fp, ctype)
                return self.send_bytes(405, "method not allowed")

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


if hasattr(socket, "AF_UNIX"):
    class UnixHTTPServer(ThreadingHTTPServer):
        """飞牛统一网关 Unix Socket 服务。"""
        address_family = socket.AF_UNIX
        gateway = True
        allow_reuse_address = False

        def server_bind(self):
            path = self.server_address
            parent = os.path.dirname(path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            try:
                os.unlink(path)
            except OSError:
                pass
            super().server_bind()
            try:
                os.chmod(path, 0o666)
            except OSError:
                pass

        def get_request(self):
            conn, _ = super().get_request()
            return conn, ("gateway", 0)
else:
    UnixHTTPServer = None


def main():
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True

    # 飞牛统一网关 Unix Socket：${TRIM_APPDEST}/app.sock
    unix_srv = None
    if UnixHTTPServer and os.environ.get("TRIM_APPDEST"):
        sock_path = os.path.join(APPDEST, "app.sock")
        try:
            unix_srv = UnixHTTPServer(sock_path, Handler)
            unix_srv.daemon_threads = True
            t = threading.Thread(target=unix_srv.serve_forever, daemon=True)
            t.start()
            print("统一网关已监听:", sock_path, flush=True)
        except Exception as exc:
            print("Unix socket 监听失败:", exc, file=sys.stderr)
            unix_srv = None

    # 自签 HTTPS 入口：浏览器仅在 HTTPS / localhost 下开放麦克风，
    # 通过 https://<NAS_IP>:8902 访问（首次点「继续前往」信任证书）即可实时录音。
    https_srv = None
    cert_fp = os.path.join(TLS_DIR, "cert.pem")
    key_fp = os.path.join(TLS_DIR, "key.pem")
    if os.path.isfile(cert_fp) and os.path.isfile(key_fp):
        try:
            https_srv = ThreadingHTTPServer(("0.0.0.0", HTTPS_PORT), Handler)
            https_srv.daemon_threads = True
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(cert_fp, key_fp)
            https_srv.socket = ctx.wrap_socket(https_srv.socket, server_side=True)
            t = threading.Thread(target=https_srv.serve_forever, daemon=True)
            t.start()
            print("HTTPS 已监听: https://0.0.0.0:%d" % HTTPS_PORT, flush=True)
        except Exception as exc:
            print("HTTPS 启动失败:", exc, file=sys.stderr)
            https_srv = None

    print("柠檬转译已启动: http://0.0.0.0:%d" % PORT, flush=True)
    print("存储目录:", config["baseDir"], flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        if unix_srv:
            unix_srv.shutdown()
            unix_srv.server_close()
            try:
                os.unlink(os.path.join(APPDEST, "app.sock"))
            except OSError:
                pass
        if https_srv:
            https_srv.shutdown()
            https_srv.server_close()


if __name__ == "__main__":
    main()
