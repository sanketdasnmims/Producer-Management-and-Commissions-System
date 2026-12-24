FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY apps/api/package.json apps/api/
COPY packages/ui/package.json packages/ui/
COPY apps/portal/package.json apps/portal/
COPY apps/operations/package.json apps/operations/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/main.js"]
