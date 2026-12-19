# syntax=docker/dockerfile:1
FROM node:24-alpine

# cloudflared — для quick tunnel, якщо PUBLIC_URL не задано
ARG TARGETARCH
ARG CLOUDFLARED_VERSION=latest
RUN apk add --no-cache ca-certificates tzdata wget \
 && ARCH="${TARGETARCH:-amd64}" \
 && if [ "$CLOUDFLARED_VERSION" = "latest" ]; then REL="latest/download"; else REL="download/${CLOUDFLARED_VERSION}"; fi \
 && wget -qO /usr/local/bin/cloudflared \
    "https://github.com/cloudflare/cloudflared/releases/${REL}/cloudflared-linux-${ARCH}" \
 && chmod +x /usr/local/bin/cloudflared \
 && cloudflared --version

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    TZ=Europe/Kyiv

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

VOLUME ["/app/data"]
EXPOSE 8787

HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["node", "--no-warnings=ExperimentalWarning", "src/index.js"]
