FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY mcp/package.json mcp/package-lock.json ./mcp/
RUN npm --prefix mcp ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node mcp/catalog.mjs mcp/analytics.mjs mcp/read-port.mjs mcp/personal-policy.mjs mcp/personal-bridge.mjs ./mcp/

COPY --chown=node:node server.mjs runtime-config.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node site ./site
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node contracts ./contracts

# Qualify the actual packaged module graph, not just Dockerfile syntax.
RUN node --input-type=module -e "await import('./src/mcp-personal-runtime.mjs')"

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["node", "scripts/readiness.mjs"]
CMD ["node", "server.mjs"]
