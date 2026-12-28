FROM node:24-alpine
RUN apk add --no-cache openssl && npm install -g pnpm@12.30.1
WORKDIR /app
COPY . .
# --filter ставит только нужное серверу, без React Native. Скачанное хранится в кеше сборки
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@taxi/api..." \
 && pnpm --filter "@taxi/api" db:generate \
 && pnpm --filter "@taxi/api..." build
ENV NODE_ENV=production
RUN mkdir -p /data/files && chown -R node:node /data/files
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
