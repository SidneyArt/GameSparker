FROM node:24-bookworm-slim AS source
WORKDIR /opt/gamesparker
COPY . .
RUN if [ -f gamesparker-studio-source.tar.gz ]; then tar --warning=no-unknown-keyword -xzf gamesparker-studio-source.tar.gz; fi

FROM node:24-bookworm-slim AS build
WORKDIR /opt/gamesparker/app
COPY --from=source /opt/gamesparker/app/package.json /opt/gamesparker/app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=source /opt/gamesparker/app ./
RUN npm run build && node deploy/modelscope-assets.mjs && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim AS runtime
WORKDIR /opt/gamesparker
ENV NODE_ENV=production PORT=7860 GAMESPARKER_STUDIO_DOCKER_DATA_DIR=/var/lib/gamesparker-studio
ARG GAMESPARKER_INSTALL_BLENDER=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git openssh-client subversion ca-certificates && \
    if [ "$GAMESPARKER_INSTALL_BLENDER" = 1 ]; then apt-get install -y --no-install-recommends blender python3-numpy; fi && \
    rm -rf /var/lib/apt/lists/* && \
    install -d -m 0700 -o node -g node /var/lib/gamesparker-studio
COPY --from=build /opt/gamesparker/app/package.json ./
COPY --from=build /opt/gamesparker/app/node_modules ./node_modules
COPY --from=build /opt/gamesparker/app/dist ./dist
COPY --from=build /opt/gamesparker/app/server ./server
COPY --from=build /opt/gamesparker/app/shared ./shared
COPY --from=build /opt/gamesparker/app/web/home-art ./web/home-art
COPY --from=build /opt/gamesparker/app/desktop ./desktop
USER node
EXPOSE 7860
CMD ["node", "server/competition.ts"]
