#!/bin/bash
# Reinstall BlaxkBot's systemd supervision after a VM replacement wipes /etc.
# Idempotent: safe to run when the unit already exists (rewrites same content).
# Never prints env values. Session in ~/workspace/Blaxk_bot/session is untouched,
# so no re-pair is needed unless WhatsApp itself logged the session out (401).
set -euo pipefail

UNIT=/etc/systemd/system/blaxkbot.service
ENVFILE=/etc/systemd/system/blaxkbot.env

cat > "$UNIT" <<'EOF'
[Unit]
Description=BlaxkBot v3 WhatsApp bot
After=network-online.target
Wants=network-online.target
# The env file's proxy credentials rotate per session and go stale fast;
# an unbounded restart loop then just hammers WhatsApp with a stale version
# (2026-12-21). Cap restarts: the 5-minute watchdog relaunches the bot
# directly with its own fresh shell env (run.sh), which is the real fix.
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=/home/hatch/workspace/Blaxk_bot
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
RestartSec=60
EnvironmentFile=/etc/systemd/system/blaxkbot.env
StandardOutput=append:/tmp/blaxkbot.log
StandardError=append:/tmp/blaxkbot.log

[Install]
WantedBy=multi-user.target
EOF

# Build the env file from the current shell environment. Values are written
# to the file only (mode 600), never echoed.
umask 077
# If the caller shell has no proxy vars (e.g. a cron shell) but an env file
# already exists, keep it: overwriting with a proxy-less env makes WhatsApp
# reject the connection (405) and the bot crash-loops.
if [ -z "${HTTPS_PROXY:-}${https_proxy:-}" ] && [ -s "$ENVFILE" ]; then
  systemctl daemon-reload
  systemctl enable blaxkbot
  echo "blaxkbot supervision installed (existing env preserved, values not shown)"
  exit 0
fi
: > "$ENVFILE"
for key in HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy NO_PROXY no_proxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE; do
  val="${!key:-}"
  if [ -n "$val" ]; then
    printf '%s=%s\n' "$key" "$val" >> "$ENVFILE"
  fi
done
printf 'NODE_USE_ENV_PROXY=1\n' >> "$ENVFILE"
printf 'NODE_OPTIONS=--max-http-header-size=131072\n' >> "$ENVFILE"
# Android companion identity pairs by QR scan; pairing codes cannot complete.
printf 'QR_PAIR=1\n' >> "$ENVFILE"
chmod 600 "$ENVFILE" "$UNIT"

systemctl daemon-reload
systemctl enable blaxkbot
echo "blaxkbot supervision installed (unit + env, values not shown)"
