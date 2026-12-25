#!/usr/bin/env python3
"""An agent's line to its team: issues and merges (Gitea), chat (Mattermost), shared notes (Agensh board).

Every command also prints what is new for you since the last one: peers' notes, direct messages and channel posts.
Set TEAM_WORKER to your number, or put it first:  team.py 3 sync

  clone                              get your own checkout, at TEAM_HOME/agents/NUMBER
  sync                               only print what is new
  issues                             open issues, and who has each
  show ISSUE                         read one
  new "title" "what done means"      open an issue
  claim ISSUE "scope"                take an issue: assigns it to you and posts a CLAIM. Refused if a peer has it
  drop ISSUE                         give an issue back
  comment ISSUE "text"               write under an issue, for results that should last
  note TYPE "text" [--detail TEXT]   FACT, OBSERVED, FAIL (100 characters), PATCH_SUMMARY, SUGGESTION (300)
  grep "a&b|c"    unfold G12         search all notes; read the detail behind one
  dm WORKER "text"    say "text"     message one peer now; post to the channel
  run COMMAND ...                    run tests or a build when the machine has room: at most TEAM_SLOTS (4) at once
  land ISSUE "title"                 merge the latest main into your branch, run every check, open a PR, merge it
"""
import fcntl
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HOME = Path(os.environ.get("TEAM_HOME", Path.home() / "swarm"))
GITEA = os.environ.get("TEAM_GITEA", "http://localhost:3300")
CHAT = os.environ.get("TEAM_CHAT", "http://localhost:3301")
BOARD = os.environ.get("TEAM_BOARD", "http://localhost:3302")
ORG, REPO, CHANNEL = "saas", "app", "team-task"
CHECK = "team / check"
# What must pass before anything is merged.
CHECK_COMMAND = os.environ.get(
    "TEAM_CHECK", "pnpm install --frozen-lockfile --prefer-offline --silent && pnpm check")
# Slower checks, run as well when a branch changes something under these paths.
SCREEN_CHECK = os.environ.get("TEAM_SCREEN_CHECK", "")
SCREEN_PATHS = os.environ.get("TEAM_SCREEN_PATHS", "src/web/ test/browser/").split()

args = sys.argv[1:]
number = args.pop(0) if args and args[0].isdigit() else os.environ.get("TEAM_WORKER", "")
if not number or not args:
    sys.exit(__doc__)
ME = f"{ORG}-worker{number}"
STATE = HOME / "state" / f"{ME}.json"


def call(method, url, body=None, token=None, scheme="token"):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"{scheme} {token}"
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode()
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{method} {url.split('/api/')[-1]}: {error.code} {error.read().decode()[:300]}")
    return json.loads(text) if text.strip() else None


def secret(name):
    return (HOME / "ids" / "tokens" / name).read_text().strip()


def gitea(method, path, body=None):
    return call(method, f"{GITEA}/api/v1/repos/{ORG}/{REPO}{path}", body, secret(f"agent-{ME}.token"))


def chat(method, path, body=None):
    return call(method, f"{CHAT}/api/v4{path}", body, secret(f"agent-{ME}-mm.token"), "Bearer")


def board(method, path, body=None):
    return call(method, f"{BOARD}{path}", body)


def note(kind, text, detail=None, work=None):
    result = board("POST", "/board/team/note", {
        "thread_id": ME, "type": kind, "content": text, "detail": detail, "delegation_id": work})
    if result["status"] == "rejected":
        raise SystemExit(f"The board refused it: {result['reason']}")
    print(f"{kind} {result.get('label') or ''} {result['status']}")


def channel_id():
    return chat("GET", f"/teams/name/{ORG}/channels/name/{CHANNEL}")["id"]


def whats_new():
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    pending = board("GET", f"/pending/{ME}?limit=100")
    lines = [n["text"] for n in pending["notices"]]
    if pending["notices"]:
        board("POST", f"/shown/{ME}", {
            "ids": [n["id"] for n in pending["notices"]], "lease_token": pending.get("lease_token")})
    me = chat("GET", "/users/me")["id"]
    team = chat("GET", f"/teams/name/{ORG}")["id"]
    for channel in chat("GET", f"/users/me/teams/{team}/channels"):
        if channel["type"] != "D" and channel["name"] != CHANNEL:
            continue
        since = state.get(channel["id"], 0)
        if channel["last_post_at"] <= since:
            continue
        posts = chat("GET", f"/channels/{channel['id']}/posts?since={since + 1}")
        for post in sorted(posts["posts"].values(), key=lambda p: p["create_at"]):
            if post["user_id"] != me and not post["type"] and post["create_at"] > since:
                sender = chat("GET", f"/users/{post['user_id']}")["username"]
                where = "DIRECT MESSAGE from" if channel["type"] == "D" else "channel,"
                lines.append(f"[{where} {sender}] {post['message']}")
        state[channel["id"]] = channel["last_post_at"]
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(state))
    if lines:
        print("==== NEW FROM THE TEAM ====\n" + "\n".join(lines) + "\n==== END ====")


def lock(name):
    HOME.joinpath("locks").mkdir(parents=True, exist_ok=True)
    handle = open(HOME / "locks" / name, "w")
    fcntl.flock(handle, fcntl.LOCK_EX)
    return handle


def run(*command):
    return subprocess.run(command, text=True, capture_output=True)


def git(*command):
    result = run("git", *command)
    if result.returncode:
        raise SystemExit(f"git {' '.join(command)}:\n{result.stdout}{result.stderr}")
    return result.stdout.strip()


def setup():
    """Once per team, from up.sh: a channel with everyone in it, and no merge to main without the check."""
    team = chat("GET", f"/teams/name/{ORG}")["id"]
    channels = {c["name"]: c["id"] for c in chat("GET", f"/teams/{team}/channels?per_page=200")}
    channel = channels.get(CHANNEL) or chat("POST", "/channels", {
        "team_id": team, "name": CHANNEL, "display_name": "Team task", "type": "O"})["id"]
    for token in sorted((HOME / "ids" / "tokens").glob("agent-*-mm.token")):
        name = token.name.removeprefix("agent-").removesuffix("-mm.token")
        user = chat("GET", f"/users/username/{name}")["id"]
        chat("POST", f"/channels/{channel}/members", {"user_id": user})
    call("PATCH", f"{GITEA}/api/v1/repos/{ORG}/{REPO}/branch_protections/main",
         {"enable_status_check": True, "status_check_contexts": [CHECK]}, secret("admin.token"))


def clone():
    folder = HOME / "agents" / number
    if not folder.exists():
        header = f"http.extraHeader=Authorization: token {secret(f'agent-{ME}.token')}"
        git("clone", "-q", "-c", header, f"{GITEA}/{ORG}/{REPO}.git", str(folder))
        for key, value in (("user.name", ME), ("user.email", f"{ME}@localhost")):
            git("-C", str(folder), "config", key, value)
    print(folder)


def claim(issue, scope):
    with lock("claims"):
        current = gitea("GET", f"/issues/{issue}")
        holders = [a["login"] for a in current["assignees"] or []]
        if current["state"] != "open":
            raise SystemExit(f"#{issue} is closed.")
        if holders and holders != [ME]:
            raise SystemExit(f"REFUSED: #{issue} belongs to {holders[0]}. Take another one.")
        gitea("PATCH", f"/issues/{issue}", {"assignees": [ME]})
    note("CLAIM", f"#{issue}: {scope}"[:100], work=f"issue-{issue}")


def land(issue, title):
    folder = HOME / "agents" / number
    if Path(git("rev-parse", "--show-toplevel")).resolve() != folder.resolve():
        raise SystemExit(f"Run this in your own checkout: cd {folder}")
    branch = git("branch", "--show-current")
    if branch in ("", "main"):
        raise SystemExit("Work on a branch of your own, not main.")
    if git("status", "--porcelain"):
        raise SystemExit("Commit your changes first.")
    # One at a time: what is checked is exactly what main becomes.
    with lock("land"):
        git("fetch", "-q", "origin", "main")
        merged = run("git", "merge", "--no-edit", "origin/main")
        if merged.returncode:
            raise SystemExit("CONFLICT with main. Resolve it keeping both sides' intent, commit, and land again.\n"
                             + merged.stdout)
        commands = [CHECK_COMMAND]
        changed = git("diff", "--name-only", "origin/main...HEAD").splitlines()
        if SCREEN_CHECK and any(path.startswith(tuple(SCREEN_PATHS)) for path in changed):
            commands.append(SCREEN_CHECK)
        for command in commands:
            checked = run("sh", "-c", command)
            if checked.returncode:
                raise SystemExit(f"CHECKS FAILED on your branch with main merged in. Nothing was merged.\n{command}\n"
                                 + (checked.stdout + checked.stderr)[-5000:])
        if git("status", "--porcelain"):
            raise SystemExit("The checks changed files. Commit them and land again.")
        git("push", "-q", "origin", f"HEAD:refs/heads/{branch}")
        sha = git("rev-parse", "HEAD")
        gitea("POST", f"/statuses/{sha}", {"state": "success", "context": CHECK, "description": "pnpm check"})
        open_pulls = [p for p in gitea("GET", "/pulls?state=open&limit=50") if p["head"]["ref"] == branch]
        pull = open_pulls[0] if open_pulls else gitea("POST", "/pulls", {
            "base": "main", "head": branch, "title": title, "body": f"Closes #{issue}"})
        # Gitea works out in the background whether a new PR can merge, and refuses until it has.
        for _ in range(30):
            if gitea("GET", f"/pulls/{pull['number']}")["mergeable"]:
                break
            time.sleep(1)
        gitea("POST", f"/pulls/{pull['number']}/merge", {"Do": "merge", "merge_title_field": f"{title} (#{issue})"})
        git("fetch", "-q", "origin", "main")
    print(f"LANDED as PR {pull['number']}. Now post a PATCH_SUMMARY, then: git switch -c NEXT origin/main")


def in_a_slot(command):
    """Too many test runs at once make all of them time out, so they queue."""
    folder = HOME / "slots"
    folder.mkdir(exist_ok=True)
    files = [open(folder / str(n), "w") for n in range(int(os.environ.get("TEAM_SLOTS", 4)))]
    while True:
        for file in files:
            try:
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            return subprocess.run(command).returncode
        time.sleep(1)


def main():
    command, *rest = args
    if command == "sync":
        pass
    elif command == "setup":
        return setup()
    elif command == "clone":
        clone()
    elif command == "issues":
        for issue in gitea("GET", "/issues?state=open&type=issues&limit=50"):
            holder = ", ".join(a["login"] for a in issue["assignees"] or []) or "FREE"
            print(f"#{issue['number']} [{holder}] {issue['title']}")
    elif command == "show":
        issue = gitea("GET", f"/issues/{rest[0]}")
        print(f"#{issue['number']} {issue['title']}\n\n{issue['body']}")
        for comment in gitea("GET", f"/issues/{rest[0]}/comments"):
            print(f"\n--- {comment['user']['login']}\n{comment['body']}")
    elif command == "run":
        sys.exit(in_a_slot(rest))
    elif command == "new":
        print(f"#{gitea('POST', '/issues', {'title': rest[0], 'body': rest[1]})['number']} opened")
    elif command == "claim":
        claim(rest[0], rest[1])
    elif command == "drop":
        gitea("PATCH", f"/issues/{rest[0]}", {"assignees": []})
    elif command == "comment":
        gitea("POST", f"/issues/{rest[0]}/comments", {"body": rest[1]})
    elif command == "note":
        detail = rest[rest.index("--detail") + 1] if "--detail" in rest else None
        note(rest[0], rest[1], detail)
    elif command == "grep":
        found = board("GET", f"/board/team/grep?viewer={ME}&words={urllib.parse.quote(rest[0])}")
        print(found.get("rendered") or json.dumps(found))
    elif command == "unfold":
        found = board("GET", f"/board/team/unfold?viewer={ME}&labels={urllib.parse.quote(rest[0])}")
        print(found.get("rendered") or json.dumps(found, indent=1))
    elif command == "dm":
        ids = [chat("GET", f"/users/username/{name}")["id"] for name in (ME, f"{ORG}-worker{rest[0]}")]
        chat("POST", "/posts", {"channel_id": chat("POST", "/channels/direct", ids)["id"], "message": rest[1]})
    elif command == "say":
        chat("POST", "/posts", {"channel_id": channel_id(), "message": rest[0]})
    elif command == "land":
        land(rest[0], rest[1])
    else:
        sys.exit(__doc__)
    whats_new()


main()
