#!/bin/sh
# Stops and removes the program. Settings, keys and restore points stay, unless --purge is given.
set -eu

[ "$(id -u)" = 0 ] || { echo "Run this as root" >&2; exit 1; }
if [ -d /run/systemd/system ]; then
	systemctl disable --now airlock.service airlock-helper.service 2>/dev/null || true
	rm -f /etc/systemd/system/airlock.service /etc/systemd/system/airlock-helper.service
	systemctl daemon-reload
fi
rm -f /usr/local/bin/airlock
rm -rf /opt/airlock
if [ "${1:-}" = --purge ]; then
	rm -rf /etc/airlock /var/lib/airlock
	userdel airlock 2>/dev/null || true
	groupdel airlock 2>/dev/null || true
	echo "Removed, with settings, keys and restore points. Remove the server in the app as well."
else
	echo "Removed. Settings and restore points are still in /etc/airlock and /var/lib/airlock."
	echo "To remove those too: rm -r /etc/airlock /var/lib/airlock"
fi
