# ── AI jail image: DinD + pi ─────────────────────────────────────────────
#
# Base is the official Docker-in-Docker image: it already ships dockerd, the
# docker CLI, iptables and the entrypoint that starts the daemon. This file only
# adds what the agent needs to be useful inside the jail.
#
# Build:  docker compose -f compose.sandbox.yaml build
# Pin a base for reproducibility:  DIND_TAG=27-dind docker compose ... build

ARG DIND_TAG=dind
FROM docker:${DIND_TAG}

# Tools the agent will reach for. `docker-cli-compose` is the compose v2 plugin;
# if your alpine base lacks that package, drop the line and the agent can still
# use plain `docker` commands. `bash` matters: pi's shell tool is happier
# with bash than busybox ash. `git` matters: the harness git panel and the
# git-approval guard both run git inside this container.
RUN apk add --no-cache \
      bash \
      git \
      curl \
      ca-certificates \
      jq \
      openssh-client \
      ripgrep \
      less \
      file \
      unzip \
      nodejs \
      npm \
      python3 \
      make \
      docker-cli-compose \
    && update-ca-certificates

# The agent runtime itself (the harness only execs `pi`, it never ships it).
# Keep the version overridable; failing the build on `pi --version` catches a
# broken install immediately instead of at first chat.
ARG PI_VERSION=latest
RUN npm install -g "@earendil-works/pi-coding-agent@${PI_VERSION}" \
    && pi --version \
    && npm cache clean --force

# The workspace. The harness treats the container's WorkingDir as the browse
# root, and `docker exec` starts `pi` here, so this is the agent's cwd.
WORKDIR /workspace
RUN mkdir -p /workspace /root/.pi/agent

# Root on purpose: dockerd needs it to start, and the whole point is that the
# agent has full power *inside this container*. `docker exec` therefore runs as
# root here. The containment comes from the container boundary, not from the
# uid — see docs/SANDBOX.md.
USER root

# The inner daemon listens on the unix socket (and 2376 if TLS is enabled, which
# compose disables). Nothing is published to the host.
EXPOSE 2376

# Keep the base image's entrypoint: it starts dockerd with the right flags.
CMD ["dockerd"]
