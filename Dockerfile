# K-OS: one image serving the API and the web app on port 3000.
FROM node:22-slim AS build
WORKDIR /src
COPY apps/web/package.json apps/web/package-lock.json apps/web/
RUN npm --prefix apps/web ci
COPY apps/api/package.json apps/api/package-lock.json apps/api/
RUN npm --prefix apps/api ci
COPY apps ./apps
RUN npm --prefix apps/web run build:server && npm --prefix apps/api run build && npm --prefix apps/api prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=3000 WEB_DIR=/app/web
WORKDIR /app/api
COPY --from=build /src/apps/api/package.json ./
COPY --from=build /src/apps/api/node_modules ./node_modules
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/api/drizzle ./drizzle
COPY --from=build /src/apps/web/dist-server /app/web
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
