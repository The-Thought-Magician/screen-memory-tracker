# Set up the agent

The agent runs in WSL on a Windows 11 laptop, as a systemd user service.
It needs systemd on in WSL, Node 24, pnpm, git and a `claude` login inside WSL.

## 1. Check WSL

1. In PowerShell, run `wsl --version`.
2. In WSL, check that `/etc/wsl.conf` holds `[boot]` and `systemd=true`.
3. In WSL, run `claude` once and sign in, so analysis uses your subscription login.

## 2. Install

```sh
git clone https://github.com/The-Thought-Magician/screen-memory-tracker.git
cd screen-memory-tracker
pnpm install
mkdir -p ~/.local/bin
ln -sf "$PWD/apps/agent/src/cli.ts" ~/.local/bin/smt
```

The link gives you the `smt` command.
Make sure `~/.local/bin` is on your `PATH`.

## 3. Write the env file

```sh
mkdir -p ~/.config/smt
install -m 600 /dev/null ~/.config/smt/env
```

Put one `KEY='value'` per line in `~/.config/smt/env`:

```sh
DATABASE_URL='postgres://user:password@host/dbname?sslmode=require'
SMT_DATA_DIR='/home/you/.local/share/smt'
SMT_BATCH_CAP='120'
```

`DATABASE_URL` is the Neon connection string.
Without it the agent still takes screenshots and queues rows, and sends nothing.
`SMT_DATA_DIR` and `SMT_BATCH_CAP` are optional.
`SMT_BATCH_CAP` is the most analysis calls in 24 hours, 120 by default.
The unit and the `smt` command both read this file.

## 4. Create the tables

```sh
smt migrate
```

It prints the migrations it applied.
Run it again after an update: it applies only the new ones.

## 5. Start the service

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$PWD|" \
  apps/agent/install/smt.service > ~/.config/systemd/user/smt.service
systemctl --user daemon-reload
sudo loginctl enable-linger "$USER"
systemctl --user enable --now smt
systemctl --user status smt
```

`enable-linger` keeps the service running when no terminal is open.
Logs go to the journal: `journalctl --user -u smt`.
The unit restarts the agent if it stops, runs it at low priority, and caps it at 600 MB of memory and half a CPU.

## 6. Keep WSL open after sign-in

WSL stops when nothing uses it.
This registers a Windows scheduled task that starts at sign-in and keeps the distro open without a window.
Run it once from WSL:

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass \
  -File "$(wslpath -w apps/agent/install/keep-wsl-open.ps1)" -Distro "$WSL_DISTRO_NAME"
```

It starts at your next sign-in.
To start it now, in PowerShell: `Start-ScheduledTask -TaskName 'smt keep WSL open'`.

## Daily use

- `smt status` shows the last tick, unsent rows per table, the last batch, any quota pause, and today's calls and tokens.
- `smt pause 30` pauses capture for 30 minutes, and `smt pause` pauses it until `smt resume`.
- `smt flush` sends the queued rows to Neon now.
  The agent also does this every 20 minutes and when it stops.

## What the agent runs

| Job | When |
|---|---|
| tick and screenshots | every 2 minutes, on the wall clock |
| batch analysis | every 5 minutes, one batch at a time |
| backfill of missed windows | at most once an hour, while the screen is idle or locked, or between 01:00 and 06:00 IST |
| flush to Neon | every 20 minutes and on stop |
| delete screenshots older than 30 days | once a day |

A job that fails writes one line to the journal and does not stop the others.
When Claude reports a usage limit, analysis and backfill pause for 30 minutes.
