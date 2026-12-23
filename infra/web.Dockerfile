FROM node:24-alpine AS build
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web ./
# Next fixes the address it forwards /v1 to when it builds, so each deployment sets it here.
ARG API_URL=http://api:8000
# The landing page links to this network's public page.
ARG STATUS_PAGE=demo
ENV API_URL=$API_URL NEXT_PUBLIC_STATUS_PAGE=$STATUS_PAGE NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-alpine
WORKDIR /app
# Idle connections stay open longer than Caddy keeps them, for the reason in api.Dockerfile.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 KEEP_ALIVE_TIMEOUT=130000
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
