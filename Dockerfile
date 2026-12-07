FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json* ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/
COPY packages/client/package.json ./packages/client/
COPY packages/server/prisma ./packages/server/prisma
RUN npm ci || npm install

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
RUN npx prisma generate --schema packages/server/prisma/schema.prisma
RUN npm run build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY --from=builder /app/packages/server/prisma ./packages/server/prisma
COPY --from=builder /app/packages/server/package.json ./packages/server/package.json
COPY --from=builder /app/packages/client/.next/standalone ./standalone
COPY --from=builder /app/packages/client/.next/static ./standalone/packages/client/.next/static
COPY --from=builder /app/packages/client/public ./standalone/packages/client/public
COPY --from=builder /app/scripts/start-unified.mjs ./scripts/start-unified.mjs
COPY --from=builder /app/scripts/lib ./scripts/lib

RUN mkdir -p /app/.data/uploads /app/.data/backups /music

EXPOSE 3000
CMD ["node", "scripts/start-unified.mjs"]
