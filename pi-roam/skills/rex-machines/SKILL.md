---
name: rex-machines
description: Find and use other machines running Rex servers on the Tailscale network (and Rex hosts already added) — list or capture their sessions, run commands there, copy files, and forward ports. Use when a named machine or computer is the target, or when work should run on another host.
---

The `rex` skill covers the rex CLI itself. This skill covers reaching other machines with it.

## Find a machine

- `rex hosts check --json` lists hosts already added to Rex and whether each answers.
- `~/.config/pi/bin/rex-discover` scans this device's Tailscale network for machines answering as Rex servers and prints each one's URL (`https://<tailscale-name>.<tailnet>.ts.net`) and sessions.
- `tailscale status --json` shows every tailnet device with its OS and online state; use the OS or name to match what Sawyer called the machine before probing anything.
- A machine is a Rex host if `rex -S https://<tailscale-name> ls --json` returns sessions. If it doesn't, try `rex -S ssh://<user>@<host> ls --json` where SSH works.
- Pass `-S` the host's exact label or URL, before the command. If an address doesn't answer, Rex silently uses this machine's server, so confirm the remote host answered before reporting anything as done. If no candidate or several match, ask Sawyer.
- Add a discovered machine to Rex hosts only when Sawyer asks: `rex hosts add LABEL https://<tailscale-name>`.

## Work on it

With `-S HOST`, sessions, panes, programs, files and `localhost` all mean the host's, not yours. `$REX_BLOCK` and the current directory don't carry over: remote shells start in the host's home, so `cd` inside the command.

```sh
rex -S HOST ls --json
rex -S HOST session inspect SESSION --json
rex -S HOST capture -s SESSION -b BLOCK --trim
rex -S HOST send -s SESSION -b BLOCK 'text'        # and send-key -s SESSION -b BLOCK enter
rex -S HOST new LABEL --json
rex -S HOST run -s SESSION --label LABEL --keep-open --focus=false --json --wait -- sh -c 'cd -- DIR && exec CMD'
rex cp LOCAL HOST:dir/          # and rex cp 'HOST:logs/*.log' ./logs/
rex -S HOST forward open --url-only BLOCK
rex -S HOST client ls           # then rex -S HOST -C CLIENT do session.select session_id=...
```

Check `rex --help` and `rex COMMAND --help` for more, and `rex skill show` for the full guide.
