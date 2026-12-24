#!/bin/sh
# Installs the connector and its helper from this copy of the source. Run as root. Nothing is started,
# and running it again updates the program and leaves settings, keys and rules alone.
set -eu

[ "$(id -u)" = 0 ] || { echo "Run this as root" >&2; exit 1; }
cd "$(dirname "$0")/../.."
command -v npm >/dev/null || { echo "Install Node.js 22.18 or newer first, with npm" >&2; exit 1; }
node -e 'const [a, b] = process.versions.node.split(".").map(Number);
process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
	{ echo "Node.js 22.18 or newer is needed. This is $(node --version)" >&2; exit 1; }

# A user that can't log in and owns nothing but its own folder.
getent group airlock >/dev/null || groupadd --system airlock
id airlock >/dev/null 2>&1 ||
	useradd --system --gid airlock --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin airlock

# The system starts it with a short PATH and without /root, where tools such as nvm put Node.
runuser -u airlock -- env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin node -e '
const [a, b] = process.versions.node.split(".").map(Number);
process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>/dev/null || {
	echo "The user airlock can't start Node.js 22.18 or newer. Install it for the whole server, in /usr/bin or /usr/local/bin" >&2
	exit 1
}

# Prepared beside the old one, then swapped, so a failed download leaves what was there.
new=/opt/airlock.new
rm -rf "$new"
mkdir -p "$new/connector" "$new/src/shared"
cp -R connector/src connector/install "$new/connector/"
cp -R src/gate "$new/src/"
cp src/shared/product.ts "$new/src/shared/"
cp connector/install/package.json connector/install/package-lock.json "$new/"
# Exactly the packages in the lock file, checked by their hashes, and none of their scripts.
(cd "$new" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
chown -R root:root "$new"
chmod -R u=rwX,go=rX "$new"
rm -rf /opt/airlock.old
[ ! -e /opt/airlock ] || mv /opt/airlock /opt/airlock.old
mv "$new" /opt/airlock
rm -rf /opt/airlock.old
chmod 755 /opt/airlock/connector/src/cli.ts /opt/airlock/connector/install/*.sh
ln -sf /opt/airlock/connector/src/cli.ts /usr/local/bin/airlock

# Everything belongs to root, except the one folder the connector writes to.
install -d -o root -g root -m 755 /etc/airlock /var/lib/airlock /var/lib/airlock/local
install -d -o root -g root -m 700 /var/lib/airlock/helper
install -d -o airlock -g airlock -m 700 /var/lib/airlock/connector

if [ -d /run/systemd/system ]; then
	install -m 644 connector/install/airlock.service connector/install/airlock-helper.service /etc/systemd/system/
	systemctl daemon-reload
	if systemctl is-active --quiet airlock airlock-helper; then
		echo "The version from before is still running. To change over: systemctl restart airlock-helper airlock"
	fi
else
	echo "This server doesn't use systemd, so start 'airlock helper' as root and 'airlock run' as airlock yourself."
fi
echo "Installed. Next: airlock enroll URL CODE"
