# How files are changed safely

`connector/src/files.ts` runs in the root helper, so a mistake here would reach the whole server.

## What it does

- Works only inside the `folders` in the server's own settings, and never in the connector's own state folder. Paths must be written plainly: no `..`, `.`, `//` or control characters.
- Opens every folder from the one above it, starting at `/`, and refuses links. `/proc/self/fd/N/name` does what `openat` does in other languages. After the restore point is saved, it walks the whole path again. A folder swapped for a link is refused, whenever it is swapped.
- Every folder from `/` down to an allowed folder must belong to root, with nobody else able to write in it. For a change, that holds for every folder down to the file itself. Looking also works in folders below that belong to an app.
- Refuses files with a second name (hard links), pipes, devices, setuid and setgid files, and for changes also files over 200 KB or that aren't UTF-8 text.
- Writes a temporary file beside the old one, sets owner and mode, waits until it is on disk, and renames it. A new file appears only if that name is still free.
- A plan's hash covers path, content, owner and mode. Undo needs all four to be what the change left.
- Widens a read to whole lines, up to 8 KB each way. It looks for secrets in 32 KB on both sides too, so that starting in the middle of a key doesn't get half of it. Refuses new content that still has a `[hidden: ...]` marker in it.

## Changing part of a file

`file.edit` replaces the one place where an exact text is. An agent can't write back a whole file that has hidden secrets in it, so this is how it changes one.

- The text is only looked for outside what was hidden. A right guess at a password gets the same answer as a wrong one.
- What counts as a secret must be the same before and after. So an agent can't take the name off a password to see it, and can't have something harmful hidden from whoever approves.
- Rules that name `file.write` hold for it too.

## What it can't close

Node has no `openat2` and no rename that compares first.

- Between the last look at a file and the rename there is a moment, well under a millisecond, in which another program running as root, or one that already has the file open for writing, can change it. That change is lost, and the restore point doesn't have it. The same goes for a delete. It can't lead outside the folder.
- A program that keeps the old file open goes on writing to the old one. Logs are a poor thing to change this way.
- Another disk or folder mounted inside an allowed folder is treated as part of it. Only root can mount one.
- A file whose second name was removed looks like any other. Whoever can write in a folder below an allowed one can move files they own into it, and agents can read them there.
- Rules go by the path. If an app moves a file it owns to another name, the rules for the new name apply.
- Access lists (ACLs), extended attributes, SELinux labels and the time of change aren't kept. The mode, owner and content are.
- If the server loses power halfway, a file named `.airlock-….tmp`, readable only by root or with the new file's rights, can stay behind. In the worst case it is a second name for a file that was just created, and that file is refused until the leftover is removed.
