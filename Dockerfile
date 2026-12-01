ARG BUN_IMAGE=oven/bun:1.4.5

FROM ${BUN_IMAGE}

WORKDIR /app

# Use a domestic main mirror while retaining the official security repository.
RUN sed -i -E 's|https?://deb\.debian\.org/debian/?$|https://mirrors.tuna.tsinghua.edu.cn/debian|' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY . .

# ACT: 保留工作区与依赖以兼容运行时动态加载；需要缩减镜像时再拆分构建阶段。
RUN bun install --frozen-lockfile

# COPY preserves source modes; the runtime user must own source and generated files.
RUN bun run build:server \
    && mkdir -p data/workspaces/myProject \
    && chown -R bun:bun /app

ENV NODE_ENV=production
ENV TOONFLOW_DATA_DIR=/app/data

USER bun
EXPOSE 3000

CMD ["bun", "build/server/index.js"]
