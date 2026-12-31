# MAIP edge agent: MMT capture tools + a small HTTPS agent. Built on the edge by MAIP's
# setup (build context: this folder plus packages/*.deb from src/server/mmt-packages).
FROM ubuntu:22.04
ARG DEBIAN_FRONTEND=noninteractive

# gcc and the -dev headers compile the rules pushed by MAIP; openssl makes the TLS certificate
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl xz-utils openssl libcap2-bin \
        gcc libc6-dev libxml2-dev libpcap-dev libconfuse-dev \
    && rm -rf /var/lib/apt/lists/*

ARG NODE_VERSION=24.24.0
ARG NODE_SHA256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
RUN curl -fsSLo /tmp/node.tar.xz https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz && \
    echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - && \
    tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 node-v${NODE_VERSION}-linux-x64/bin/node && \
    rm /tmp/node.tar.xz

# mmt-probe's install script calls systemctl, absent in containers: stub it
COPY packages/ /tmp/mmt-packages/
RUN ln -s /bin/true /usr/local/bin/systemctl && \
    dpkg -i /tmp/mmt-packages/mmt-dpi*.deb /tmp/mmt-packages/mmt-security*.deb /tmp/mmt-packages/mmt-probe*.deb && \
    rm /usr/local/bin/systemctl && ldconfig && rm -rf /tmp/mmt-packages && \
    setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v mmt-probe)")" && \
    setcap cap_net_raw,cap_net_admin+eip "$(readlink -f /opt/mmt/security/bin/mmt_security)"

# The agent runs unprivileged; only the two capture binaries get raw-socket capabilities
RUN useradd --system --create-home --home-dir /var/lib/maip-agent agent
WORKDIR /opt/maip-agent
COPY server.js entrypoint.sh ./
COPY lib/ ./lib/
USER agent
ENV AGENT_WORK_DIR=/var/lib/maip-agent AGENT_PORT=8443
VOLUME /var/lib/maip-agent
ENTRYPOINT ["/bin/sh", "/opt/maip-agent/entrypoint.sh"]
