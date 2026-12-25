# EMBER: Next.js standalone + headless MCP bundle. Non-root, read-only rootfs friendly.
FROM node:26-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g yarn@1.22.22 --no-audit --no-fund
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 CI=1
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile
COPY . .
RUN yarn build
# Prisma CLI isolated (standalone output does not contain it); used only by the entrypoint for `migrate deploy`.
RUN npm install --prefix /opt/prisma-cli --no-save --no-audit --no-fund prisma@7.10.1 \
 && DATABASE_URL=file:/tmp/prime.sqlite node /opt/prisma-cli/node_modules/prisma/build/index.js migrate deploy --config /app/prisma.config.ts >/dev/null \
 && rm -f /tmp/prime.sqlite* # primes the schema engine binary into /opt/prisma-cli (rootfs is read-only at runtime)

FROM node:26-bookworm-slim AS runner
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 HOME=/tmp \
    EMBER_DB_PATH=/data/ember.sqlite EMBER_PASSPHRASE_DIR=/data/passphrases NODE_PATH=/opt/prisma-cli/node_modules
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 10001 ember && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin ember \
 && mkdir /data && chown 10001:10001 /data && chmod 700 /data
WORKDIR /app
COPY --from=build --chown=0:0 /app/.next/standalone ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/bin ./bin
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
COPY --from=build /opt/prisma-cli /opt/prisma-cli
COPY scripts/docker-entrypoint.sh /usr/local/bin/ember-entrypoint
RUN chmod 755 /usr/local/bin/ember-entrypoint
USER 10001:10001
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["ember-entrypoint"]
CMD ["node", "server.js"]
