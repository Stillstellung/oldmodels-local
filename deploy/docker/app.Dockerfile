# The Next.js application. Built without output:'standalone' on purpose:
# next.config.mjs is hash-pinned by contracts/revision.json, so changing it
# would fail `npm run contracts:verify`. Production dependencies are installed
# separately instead, which achieves the same shrink without touching the lock.
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Empty base path: the app is served at the root of its own host, not under
# /sandbox as the Vercel deployment is. Next inlines this at build time.
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH}
RUN npx next typegen && npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY next.config.mjs tsconfig.json ./
COPY app ./app
COPY web ./web
COPY lib ./lib
COPY config ./config
COPY contracts ./contracts
COPY packages ./packages
# Only the Node half of services/ is needed at runtime; the Python workers ship
# in their own images.
COPY services/storage ./services/storage
COPY services/media ./services/media
COPY services/workers/audio/artifact-lock.json ./services/workers/audio/artifact-lock.json
COPY services/workers/media-presets.json ./services/workers/media-presets.json
COPY services/http ./services/http
COPY services/jobs ./services/jobs
COPY services/providers ./services/providers
COPY services/accounts ./services/accounts
COPY services/performance ./services/performance
COPY tools/operations ./tools/operations
USER node
EXPOSE 3000
# npm start binds 127.0.0.1, which would never accept traffic from a Service.
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
