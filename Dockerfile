# Build the static frontend with the same Node major version used locally.
FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

# Build the standalone Go importer and static-file server.
FROM golang:1.26-bookworm AS backend
WORKDIR /build
COPY server/go.mod ./
COPY server/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /fluxforge .

# A small, non-root image with the CA bundle needed for HTTPS subscriptions.
FROM alpine:3.23
WORKDIR /app
COPY --from=backend /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=backend /fluxforge /app/fluxforge
COPY --from=frontend /build/dist /app/dist
ENV FLUXFORGE_LISTEN_ADDR=0.0.0.0:5173 \
    FLUXFORGE_WEB_ROOT=/app/dist \
    FLUXFORGE_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
EXPOSE 5173
USER 65532:65532
ENTRYPOINT ["/app/fluxforge"]
