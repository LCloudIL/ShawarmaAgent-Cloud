FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && install -d -o node -g node -m 0700 /state
COPY client.mjs server.mjs ./
USER node
CMD ["node","server.mjs"]
