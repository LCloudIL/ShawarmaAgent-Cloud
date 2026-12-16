FROM node:22-bookworm-slim
WORKDIR /browser
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && ./node_modules/.bin/playwright-core install --with-deps chromium --only-shell && chmod -R a+rX /ms-playwright && groupadd -g 10001 pilot && useradd -m -u 10001 -g 10001 pilot && mkdir /pilot && chown 10001:10001 /pilot
COPY worker.mjs engine.mjs bridge.mjs ./
USER 10001:10001
CMD ["node","worker.mjs"]
