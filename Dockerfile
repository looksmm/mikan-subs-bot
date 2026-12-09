# syntax=docker/dockerfile:1.7
# The bot as an addon image of mikan's protocol 2: Go worker and the official SDK, no shell, run as 65532
# on a read-only root, as the host runs every addon.
#   docker buildx build --platform linux/amd64,linux/arm64 --build-arg VERSION=1.0.0 --build-arg ADDON_ID=subs-bot .
FROM --platform=$BUILDPLATFORM golang:1.27 AS build
WORKDIR /src
COPY go.mod ./
COPY cmd/ cmd/
COPY internal/ internal/
ARG TARGETOS TARGETARCH
ARG VERSION=dev
ARG ADDON_ID=subs-bot
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
      -ldflags "-s -w -X main.version=${VERSION} -X main.addonID=${ADDON_ID}" -o /out/bot ./cmd/subs-bot

FROM node:24-bookworm-slim AS sdk
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY service/ ./service/
RUN npm test

FROM gcr.io/distroless/nodejs24-debian13:nonroot
WORKDIR /app
COPY --from=sdk /app/node_modules ./node_modules
COPY package.json ./
COPY --from=sdk /app/service/main.js /app/service/panel.js ./service/
COPY --from=build /out/bot ./subs-bot
ENV NODE_OPTIONS=--max-old-space-size=64
USER 65532:65532
CMD ["service/main.js"]
