# Build the static frontend with the same Node major version used locally.
FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build
RUN npm prune --omit=dev

# Build the standalone Go importer and static-file server.
FROM golang:1.26-bookworm AS backend
WORKDIR /build
COPY server/go.mod ./
COPY server/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /fluxforge .

# Non-root production image with Node for server-side rendering and HTTPS support.
FROM node:24-bookworm-slim
WORKDIR /app/server
RUN mkdir -p /data && chown 65532:65532 /data
COPY --from=frontend /build/node_modules /app/node_modules
COPY --from=frontend /build/src /app/src
COPY package.json /app/package.json
COPY server/render.mjs ./render.mjs
COPY --from=backend /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=backend /fluxforge /app/fluxforge
COPY --from=frontend /build/dist /app/dist
ENV FLUXFORGE_LISTEN_ADDR=0.0.0.0:5173 \
    FLUXFORGE_DATA_DIR=/data \
    FLUXFORGE_WEB_ROOT=/app/dist \
    FLUXFORGE_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
EXPOSE 5173
USER 65532:65532
ENTRYPOINT ["/app/fluxforge"]
