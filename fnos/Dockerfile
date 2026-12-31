# 柠檬转译 · 飞牛 NAS 版
# 构建阶段拉取 tinyASR 引擎与中文模型，运行阶段完全离线
FROM node:20-alpine AS builder
RUN apk add --no-cache curl ca-certificates
WORKDIR /build
COPY fnos/fetch-assets.sh ./fetch-assets.sh
COPY web ./web
RUN sh ./fetch-assets.sh

FROM node:20-alpine
WORKDIR /app
COPY fnos/server.js ./server.js
COPY --from=builder /build/web ./web
ENV PORT=8080
ENV DATA_DIR=/data
RUN mkdir -p /data/models
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "server.js"]
