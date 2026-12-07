# StayBeam Hub companion. Multi-architecture (linux/amd64 for the virtual
# hub, linux/arm64 for Raspberry Pi 5). No dependencies beyond Node itself.
# Works as a Home Assistant app (built by the Supervisor from this folder) and
# as a standalone container next to Home Assistant.
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /opt/staybeam-hub
COPY package.json staybeam-hub.mjs ./
COPY lib ./lib
LABEL org.opencontainers.image.title="staybeam-hub" \
      org.opencontainers.image.source="https://github.com/ecomtraders/staybeam"
# /data holds the hub credentials (mode 0600). As an app, Supervisor mounts it.
VOLUME ["/data"]
CMD ["node", "/opt/staybeam-hub/staybeam-hub.mjs"]
