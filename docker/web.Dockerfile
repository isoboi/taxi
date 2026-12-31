FROM node:24-alpine AS build
RUN npm install -g pnpm@12.30.1
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@taxi/admin..." --filter "@taxi/site..." \
 && pnpm --filter "@taxi/admin..." --filter "@taxi/site..." build

FROM caddy:2-alpine
COPY docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/admin/dist/admin/browser /srv/admin
COPY --from=build /app/apps/site/dist /srv/site
