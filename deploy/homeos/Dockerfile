# HomeOS server with the web editor. Build from the repository's root:
#   docker build -f deploy/homeos/Dockerfile -t homeos .
FROM node:22-slim AS web
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /src
RUN npm install -g pnpm@9.14.2
COPY . .
RUN pnpm install --frozen-lockfile --filter "@opencalque/web..." \
 && pnpm --filter @opencalque/web build

FROM node:22-slim
WORKDIR /app
# The server is one file with no dependency: Node runs it as it is.
RUN echo '{"type":"module"}' > package.json && mkdir /data && chown node:node /data && chmod 700 /data
COPY packages/homeos/src/node/server.ts ./server.ts
COPY --from=web /src/apps/web/dist ./web
ENV NODE_ENV=production HOMEOS_DATA=/data HOMEOS_WEB=/app/web HOMEOS_HOST=0.0.0.0 HOMEOS_PORT=8787
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.HOMEOS_PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "server.ts"]
