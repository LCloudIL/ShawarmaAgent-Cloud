FROM node:24-bookworm-slim AS deps
WORKDIR /opt/ravioli
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --include=optional --ignore-scripts --no-audit --no-fund \
 && test -x node_modules/.bin/copilot \
 && chmod 755 node_modules/@github/copilot-linux-*/copilot \
 && chmod 755 node_modules/@github/copilot-sdk-linux-*/prebuilds/linux-*/copilot-runtime

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -m 0700 -o node -g node /state \
 && install -d -m 0555 /work
WORKDIR /opt/ravioli
COPY --from=deps /opt/ravioli/ ./
COPY server.ts adapter.ts ./
ENV HOME=/state COPILOT_HOME=/state/.copilot COPILOT_TELEMETRY_DISABLED=true \
    PATH=/opt/ravioli/node_modules/.bin:/usr/local/bin:/usr/bin:/bin
WORKDIR /work
USER node
# The SDK mirrors runtime stderr. Discard both service streams, not the owner's separate CLI TTY.
# No request arguments are ever passed to the startup command. No public port mapping.
CMD exec /usr/bin/env -i HOME=/state PATH=/usr/local/bin:/usr/bin:/bin COPILOT_TELEMETRY_DISABLED=true node /opt/ravioli/server.ts >/dev/null 2>&1
