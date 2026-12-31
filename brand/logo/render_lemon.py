# -*- coding: utf-8 -*-
"""用苹果原版柠檬 emoji（160px 透明底）重渲染 1024 图标：按包围盒居中、略放大、保持质感。"""
import os
import numpy as np
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "gen", "apple-lemon-160.png")
OUT = os.path.join(HERE, "final")
os.makedirs(OUT, exist_ok=True)
W = 1024

emo = Image.open(SRC).convert("RGBA")
a = np.asarray(emo, dtype=np.float64)
rgb = a[..., :3]
al255 = a[..., 3]
al = al255 / 255.0
pre = rgb * al[..., None]

ys, xs = np.where(al255 > 16)
bx0, bx1, by0, by1 = xs.min(), xs.max(), ys.min(), ys.max()
bw = bx1 - bx0 + 1
target_w = 760.0
s = target_w / bw
S = int(round(160 * s))


def resize_f(ch, size):
    im = Image.fromarray(ch.astype(np.float32), mode="F").resize((size, size), Image.LANCZOS)
    return np.asarray(im, dtype=np.float64)


alR = np.clip(resize_f(al255, S), 0, 255)
preR = np.stack([resize_f(pre[..., i], S) for i in range(3)], axis=-1)
rgbR = np.clip(preR / np.maximum(alR[..., None] / 255.0, 1e-3), 0, 255).astype(np.uint8)
alR8 = alR.astype(np.uint8)
emo_big = Image.fromarray(np.dstack([rgbR, alR8]), "RGBA")
emo_big = emo_big.filter(ImageFilter.UnsharpMask(radius=2.0, percent=70, threshold=2))

# 深空底 + 暖金光晕
yy, xx = np.mgrid[0:W, 0:W]
d = np.sqrt((xx - 512.0) ** 2 + (yy - 512.0) ** 2) / 640.0
g = np.clip(1 - d, 0, 1) ** 1.6 * 0.2
base = np.array([13, 13, 15], float)
glow = np.array([245, 194, 66], float)
bg = base[None, None, :] * (1 - g[..., None]) + glow[None, None, :] * g[..., None]
bg = np.clip(bg, 0, 255).astype(np.uint8)
canvas = Image.fromarray(bg, "RGB").convert("RGBA")

# 把 emoji 包围盒中心放到画布中心
ecx = (bx0 + bx1) / 2.0
ecy = (by0 + by1) / 2.0
ox = int(round(512 - ecx * s))
oy = int(round(512 - ecy * s))
canvas.alpha_composite(emo_big, (ox, oy))
out = canvas.convert("RGB")
out.save(os.path.join(OUT, "icon-lemon-1024.png"))
out.save(os.path.join(OUT, "lemon-base-1024.png"))
out.resize((200, 200), Image.LANCZOS).save(os.path.join(OUT, "icon-lemon-200.png"))

arr = np.asarray(out).astype(int)
lum = (arr * [0.299, 0.587, 0.114]).sum(axis=2)
m = lum > 60
ys2, xs2 = np.where(m)
print("bbox x", xs2.min(), xs2.max(), "y", ys2.min(), ys2.max(),
      "center", (xs2.min() + xs2.max()) // 2, (ys2.min() + ys2.max()) // 2,
      "w", xs2.max() - xs2.min() + 1)
