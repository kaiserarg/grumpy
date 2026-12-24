# The connector

The program on your own server that decides what an AI agent may do there. It opens one connection out to the service, checks everything that comes in, and does only the typed operations in [`src/gate/operations.ts`](../src/gate/operations.ts). It has no command that runs a command.

**Early preview: do not use on production until an outside security review.** It controls only what goes through it. An agent that also has a cloud key, an SSH key or a database password can still go around it, so take those away first.

## Two programs

- `airlock run` is the connector. It has its own user, talks to the service, and reads and changes databases.
- `airlock helper` runs as root, because files and Docker need it. It has no network. It listens on `/run/airlock/helper.sock`, which only the connector's group can open, and checks the service's signature, your rules, the plan and the approval again by itself. It keeps its own record of what it planned and started. If somebody takes over the connector's user, the helper still does only what your rules or a person allow.

That user can read what the connector can: the settings with the database passwords. Give those database roles as few rights as you can.

## Install

You need Linux with systemd and Node.js 22.18 or newer. From a copy of this repository:

```sh
sudo connector/install/install.sh
sudo airlock enroll https://THE-ADDRESS-IN-THE-APP CODE
```

The code comes from the app and works once, for ten minutes. Then say what agents may be let into. A folder is checked before it is added, and refused with the reason if somebody other than root could swap what is in it:

```sh
sudo airlock folders add /srv/shop
```

Databases and Docker are tried before they are saved. For a database, make [its two roles](#the-databases-two-roles) first. The command asks for their passwords, so they don't end up in the shell's history:

```sh
sudo airlock databases add shop
sudo airlock docker on
```

`docker on` lets agents see every container and its logs. Starting, stopping and restarting wait for a person, unless your rules say otherwise. All of this is in `/etc/airlock/connector.json`, which you can also edit yourself.

One thing is open from the start: agents can see the server's name, memory and disks, and which programs run, with their arguments. To close that, add `{ "id": "no-host", "outcome": "never", "kinds": ["host.*"] }` to your rules.

Folders have to belong to root, and so does every folder above them. [How files are changed](../docs/files.md) says why.

```sh
sudo systemctl enable --now airlock-helper airlock
sudo airlock status
sudo airlock devices accept KEY --name "My phone"
```

The app shows the whole command. It prints the key's short name and asks whether the phone shows the same: look at the phone itself, not at the app on another screen.

## The database's two roles

Agents read with one role and change with another, so that a read can't write whatever the query says. Make both as the database's owner or administrator, for example with `sudo -u postgres psql shop`. Choose two long passwords first.

```sql
CREATE ROLE airlock_read LOGIN PASSWORD 'CHOOSE-ONE';
CREATE ROLE airlock_write LOGIN PASSWORD 'CHOOSE-ANOTHER';

GRANT USAGE ON SCHEMA public TO airlock_read, airlock_write;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO airlock_read, airlock_write;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO airlock_write;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO airlock_write;
```

- Is there a table that agents shouldn't see, such as one with passwords or sessions? `REVOKE ALL ON sessions FROM airlock_read, airlock_write;`. This holds whatever the rules say.
- Tables made later aren't open by themselves. Repeat the last three lines after adding one, and the `REVOKE` too.
- For other schemas than `public`, repeat the four `GRANT` lines with their name.
- Extensions such as `dblink`, `http` and `pg_net` let anyone who may read also reach other places, so a reading role that can use one is refused. Drop the extension if nothing needs it. Otherwise take it from everybody with `REVOKE EXECUTE ON FUNCTION ... FROM PUBLIC`, for each function that `airlock status` names, and grant it to the roles that do need it.
- Never use the app's own user, or `postgres`, for reading. A reading role that can do more than read is refused.

`sudo airlock status` tries both, and says what is wrong with them.

## Your rules

`/etc/airlock/policy.json` is yours alone. Nothing from the network can change it, and the rules in the app can only be stricter. It is read again for every operation. If it is missing or broken, nothing is allowed. Without rules, looking is allowed and every change waits for a person.

```json
{
	"version": 1,
	"rules": [
		{ "id": "no-secrets", "outcome": "never", "paths": ["/srv/shop/.env"] },
		{ "id": "config", "outcome": "approve", "critical": true, "paths": ["/srv/shop/config/**"] }
	]
}
```

A change runs without asking only when a rule here and a rule in the app both let it:

```json
{
	"id": "small-order-changes",
	"outcome": "run",
	"kinds": ["database.update"],
	"tables": ["shop/public.orders"],
	"maxRows": 50
}
```

`maxRows` then holds for an hour and for each table, so an agent can't change a whole table 50 rows at a time. After that, changes wait for a person.

`sudo airlock policy check` finds mistakes. The fields are in [`src/gate/policy.ts`](../src/gate/policy.ts).

A `critical` change can't be approved by phone. `sudo airlock approve ID` shows it whole, and asks. The approval holds for five minutes, for that exact plan, once.

## Stop everything

`sudo airlock pause` works at once, also without a connection. Nothing new starts until `sudo airlock resume`. A change that is already running is finished.

## Where things are

| Place                        | What                                                          | Whose              |
| ---------------------------- | ------------------------------------------------------------- | ------------------ |
| `/etc/airlock`               | Settings, rules, the pause                                    | root               |
| `/var/lib/airlock/connector` | The server's key, its journal, restore points for databases   | the `airlock` user |
| `/var/lib/airlock/helper`    | What the helper planned and started, restore points for files | root               |
| `/var/lib/airlock/local`     | Approvals given with `airlock approve`                        | root               |
| `/opt/airlock`               | The program                                                   | root               |

Restore points hold what was there before, secrets included. They stay on this server for 30 days. A change is refused when saving one would leave less than 512 MB free on the disk, or a twentieth of a small one.

Logs: `journalctl -u airlock -u airlock-helper`. Every refusal has a line.

`sudo /opt/airlock/connector/install/uninstall.sh` removes the program and keeps settings and restore points. With `--purge` it removes those too.

## Trying it without installing

```sh
export AIRLOCK_CONFIG=/tmp/try/etc AIRLOCK_STATE=/tmp/try/state
node connector/src/cli.ts enroll http://localhost:5173 CODE
node connector/src/cli.ts run --in-process
```

`--in-process` runs both programs as one, as whoever starts it. Nothing separates them then, and the folders above the first one in `folders` aren't checked. It is for tests only.
