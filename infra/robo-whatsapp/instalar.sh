#!/bin/bash
# Instala ou atualiza o robô na VM (Debian 12). Roda como root, na pasta com robo.mjs, lib.mjs, package*.json e balcao-robo.service.
# Não mexe em /etc/balcao-robo.env (os segredos são gravados à parte).
set -euo pipefail
NODE_VER=v22.23.5
if [ ! -x /opt/node/bin/node ] || [ "$(/opt/node/bin/node -v)" != "$NODE_VER" ]; then
  apt-get update -qq && apt-get install -y -qq xz-utils curl ca-certificates >/dev/null
  curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-linux-x64.tar.xz" -o /tmp/node.tar.xz
  curl -fsSL "https://nodejs.org/dist/${NODE_VER}/SHASUMS256.txt" | grep "node-${NODE_VER}-linux-x64.tar.xz" | sed 's#  .*#  /tmp/node.tar.xz#' | sha256sum -c -
  rm -rf /opt/node && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && rm /tmp/node.tar.xz
fi
getent group balcao >/dev/null || groupadd --system balcao
id balcao >/dev/null 2>&1 || useradd --system -g balcao --home /var/lib/balcao-robo --shell /usr/sbin/nologin balcao
install -d -o balcao -g balcao -m 700 /var/lib/balcao-robo /var/lib/balcao-robo/auth
install -d -m 755 /opt/balcao-robo
install -m 644 robo.mjs lib.mjs package.json package-lock.json /opt/balcao-robo/
cd /opt/balcao-robo && PATH=/opt/node/bin:$PATH npm ci --omit=dev --no-audit --no-fund --ignore-scripts >/dev/null
install -m 644 "$OLDPWD/balcao-robo.service" /etc/systemd/system/balcao-robo.service
# Memória curta no e2-micro (1 GB): 1 GB de troca evita o robô ser morto no npm ci ou num pico.
if [ ! -f /swapfile ]; then fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
systemctl daemon-reload
systemctl enable balcao-robo >/dev/null
if [ -f /etc/balcao-robo.env ]; then systemctl restart balcao-robo; echo "robô reiniciado"; else echo "falta /etc/balcao-robo.env"; fi
