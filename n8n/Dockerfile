FROM n8nio/n8n:latest

USER root

# Install docker CLI binary — architecture-aware, no package manager required
RUN ARCH=$(uname -m) && \
    DOCKER_VERSION=27.5.1 && \
    wget -qO- "https://download.docker.com/linux/static/stable/${ARCH}/docker-${DOCKER_VERSION}.tgz" \
    | tar -xz --strip-components=1 -C /usr/local/bin docker/docker && \
    chmod +x /usr/local/bin/docker

USER node
