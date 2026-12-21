#!/bin/bash
# BlaxkBot starter — live-proxy-env first.
#
# Why: the egress proxy credentials rotate per session and the copy saved in
# /etc/systemd/system/blaxkbot.env goes stale within minutes (2026-12-21:
# curl through the saved env fails, fresh shell env works; systemd then
# crash-loops on 90s connection timeouts with a stale WhatsApp version).
# So when the calling shell has a live proxy, launch node directly
# inheriting that env. The watchdog cron runs in a fresh shell every 5
# minutes, so every watchdog restart gets fresh credentials. The systemd
# unit + env file remain only as a fallback (e.g. VM replacement before the
# watchdog's first run), and we refresh that env file from the live shell
# whenever we can so the fallback is as fresh as possible.
#
# Idempotent: if the bot is already running AND connected, do nothing.
# Cooldown hold: while .hold exists (intentional stop), do not start.
BOT_DIR=/home/hatch/workspace/Blaxk_bot
LOG=/tmp/blaxkbot.log
if [ -f "$BOT_DIR/.hold" ]; then exit 0; fi

if pgrep -f '(^|/)node src/index\.js$' > /dev/null; then
  # Running is not enough: a process stuck connecting on stale proxy creds
  # never connects. Trust the log's last connection-state line.
  last_state=$(grep -aE 'BlaxkBot Connected!|Connection closed|Connection did not open' "$LOG" 2>/dev/null | tail -1)
  case "$last_state" in
    *'BlaxkBot Connected!'*) exit 0 ;;
  esac
  # Running but not connected: stop it (and any systemd restart loop)
  # and fall through to a fresh launch.
  systemctl stop blaxkbot > /dev/null 2>&1 || true
  pkill -f '(^|/)node src/index\.js$' 2>/dev/null || true
  sleep 2
  pkill -9 -f '(^|/)node src/index\.js$' 2>/dev/null || true
fi

# Refresh supervision (unit + env file) from this shell when it has a live
# proxy; also covers VM replacement where /etc was wiped. Best effort:
# direct launch below does not depend on it.
if [ -n "${HTTPS_PROXY:-}${https_proxy:-}" ]; then
  bash "$BOT_DIR/deploy/install-supervision.sh" > /dev/null 2>&1 || true
elif [ -f /etc/systemd/system/blaxkbot.env ]; then
  # No live proxy in this shell: fall back to the saved env (may be stale;
  # the next watchdog run in a fresh shell will fix it).
  set -a
  . /etc/systemd/system/blaxkbot.env
  set +a
fi

export NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-http-header-size=131072}"
# Android companion identity pairs by QR scan; pairing codes cannot complete.
export QR_PAIR="${QR_PAIR:-1}"
cd "$BOT_DIR"
setsid nohup node src/index.js >> "$LOG" 2>&1 < /dev/null &
disown
