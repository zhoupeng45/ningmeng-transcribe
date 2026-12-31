#!/usr/bin/env sh
# 柠檬转译 · 拉取 tinyASR 官方引擎与中文模型包（仅首次构建/安装需要联网）
# 来源：dkaraush/tinyasr（Apache-2.0）
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="https://raw.githubusercontent.com/dkaraush/tinyasr/main"
WASM_DIR="$ROOT/web/wasm"
MODEL_DIR="$ROOT/web/models"
mkdir -p "$WASM_DIR" "$MODEL_DIR"

get() {
  url="$1"; dest="$2"
  if [ -s "$dest" ]; then echo "已存在: $(basename "$dest")"; return; fi
  echo "下载: $(basename "$dest") …"
  curl -fL --retry 3 --connect-timeout 20 -o "$dest" "$url" || {
    echo "下载失败: $url"; rm -f "$dest"; exit 1;
  }
}

# 4 个 WebAssembly 引擎变体
for f in tinyasr.wasm tinyasr-relaxed.wasm tinyasr-mt.wasm tinyasr-mt-relaxed.wasm; do
  get "$BASE/web/$f" "$WASM_DIR/$f"
done

# 中文包内置 + 公共组件（VAD / 语种识别 / 分段）
for f in zh.tzf.gz silero_vad.onnx.gz tinylid.bin.gz tinypar.tpar.gz; do
  get "$BASE/models/$f" "$MODEL_DIR/$f"
done

echo "引擎与中文模型已就绪，可完全离线使用。"
