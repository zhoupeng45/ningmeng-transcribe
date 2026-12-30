#!/usr/bin/env bash
# 柠萌转译 · 一键拉取引擎/中文包并打包签名版 .fpk
# 用法：在项目根或本目录执行  bash build.sh
# 前提：本机已导入开发者证书（fnpack cert import -key developer.key -crt developer.crt）
set -e
cd "$(dirname "$0")"
WEB="app/server/web"
BASE="https://raw.githubusercontent.com/dkaraush/tinyasr/main"
mkdir -p "$WEB/wasm" "$WEB/models" "$WEB/engine"

# 同步共享前端最新代码（保留已拉取的 wasm/models 二进制）
cp -f ../web/index.html ../web/styles.css ../web/app.js ../web/storage.js ../web/sw.js ../web/LICENSE.txt "$WEB/"
cp -f ../web/engine/*.js "$WEB/engine/"

get() {
  url="$1"; dest="$2"; local_from="../web/$(basename "$(dirname "$dest")")/$(basename "$dest")"
  if [ -s "$dest" ]; then echo "已存在: $(basename "$dest")"; return; fi
  if [ -s "$local_from" ]; then cp "$local_from" "$dest"; echo "从本地复制: $(basename "$dest")"; return; fi
  echo "下载: $(basename "$dest") …"
  curl -fL --retry 3 --connect-timeout 20 -o "$dest" "$url" || { echo "下载失败: $url"; rm -f "$dest"; exit 1; }
}

# WebAssembly 引擎 4 个变体
for f in tinyasr.wasm tinyasr-relaxed.wasm tinyasr-mt.wasm tinyasr-mt-relaxed.wasm; do
  get "$BASE/web/$f" "$WEB/wasm/$f"
done
# 中文包内置 + 公共组件（VAD / 语种识别 / 分段）
for f in zh.tzf.gz silero_vad.onnx.gz tinylid.bin.gz tinypar.tpar.gz; do
  get "$BASE/models/$f" "$WEB/models/$f"
done

FNPACK="./fnpack.exe"
[ -x "$FNPACK" ] || FNPACK="../fpk/fnpack.exe"
echo "打包签名版 fpk（非 root 上架版）…"
"$FNPACK" build
mkdir -p dist
cp nmtranscribe.fpk "dist/柠萌转译-1.0.0-store.fpk"
rm -f nmtranscribe.fpk
echo "完成：dist/柠萌转译-1.0.0-store.fpk"
