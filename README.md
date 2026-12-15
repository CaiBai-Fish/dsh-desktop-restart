# dsh-desktop-restart

English · [简体中文](README.zh.md)

Restart, sign-in autostart and silent start controls for the official DSH desktop client.

## Background

Release builds of the official desktop client expose no restart command: after
quitting, the client must be opened again by hand, which is inconvenient after
changing a plugin or the profile configuration. Sign-in autostart and silent
start also have to be maintained manually. This plugin adds these capabilities
inside the client.

## Features

- **Restart the client**: a "Restart" button at the sidebar foot. The first
  click arms it; a second click within five seconds restarts. When turns or
  background jobs are running, the confirmation says they will be interrupted.
- **Start on sign-in**: a switch in Settings → General that adds or removes the
  current user's logon entry.
- **Silent start**: a switch in Settings → General. When start on sign-in is
  enabled, the client launches at Windows sign-in and stays in the system tray
  without showing the main window.
- **Slash command**: run `/restart-desktop` from the command palette.

## Install

Requirements: the DSH desktop client on Windows, and the pnpm that ships with
the client.

1. Place the plugin in any directory, for example
   `E:/sourse/plugins/dsh-desktop-restart`:

   ```powershell
   git clone https://github.com/CaiBai-Fish/dsh-desktop-restart.git E:/sourse/plugins/dsh-desktop-restart
   ```

2. Add it to the desktop profile:

   ```powershell
   cd $env:USERPROFILE\.dsh\profiles\desktop
   pnpm add link:E:/sourse/plugins/dsh-desktop-restart
   ```

   Or create the directory junction by hand:

   ```powershell
   New-Item -ItemType Junction `
     -Path $env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-desktop-restart `
     -Target E:\sourse\plugins\dsh-desktop-restart
   ```

3. Append `dsh-desktop-restart` to `dsh.profile.bundles` in the profile's
   `package.json`:

   ```json
   {
     "dsh": {
       "profile": {
         "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-desktop-restart"]
       }
     }
   }
   ```

4. Restart the client once to load the plugin.

## Usage

### Restart the client

The "Restart" button at the sidebar foot:

- The first click arms it and turns the button red; a second click within five
  seconds restarts, and the armed state expires on its own.
- When turns or background jobs are running, the confirmation says they will be
  interrupted.
- The app quits completely and is launched again from its install directory by
  Explorer. Sessions, settings and workspaces stay on disk.

The slash command `/restart-desktop` restarts 2.5 seconds after it runs.

### Start on sign-in and silent start

Settings → General:

- **Start on sign-in**: enabling writes the value `DeepSeek Harness` under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` pointing at the
  installed client; disabling removes that value.
- **Silent start**: when enabled, the logon entry runs
  `%USERPROFILE%\.dsh\scripts\dsh-desktop-restart-silent.ps1`. The script
  launches the client, waits for its main window to appear, then hides it to
  the system tray; clicking the tray icon opens the window again.
- Silent start takes effect only while start on sign-in is enabled; it can be
  switched on beforehand.
- When an existing value points at another path (the client was moved), the row
  says so, and toggling once rewrites it to the current path.
- It affects only the current user, leaves other startup entries alone and needs
  no administrator rights.

The silent-start preference is stored in
`%USERPROFILE%\.dsh\desktop-restart.json`.

## Implementation

- `lib/index.js` (Host): registers the routes and command.
  - `GET/POST /api-desktop-restart`: support and active-work query, and
    scheduling a restart.
  - `GET/POST /api-desktop-autostart`: query and toggle start on sign-in and
    silent start; the request body may carry the boolean fields `enabled` and
    `silent`.
  - `/restart-desktop`: the command-palette restart command.
- `lib/client.js` (browser): registers `sidebar.footer.action` for the restart
  button and `settings.general.item` for the two settings rows.

A child process spawned by the Host cannot perform the restart: the desktop
shell keeps its backend in a job object, so terminating the Host also terminates
what the Host spawned. The Host therefore starts a short-lived PowerShell that
asks WMI (`Win32_Process.Create`) to run a batch file. That process belongs to
`WmiPrvSE`, survives the Host, stops the client and launches it again. The
batch runs under the system environment, never inherits
`ELECTRON_RUN_AS_NODE`, and starts the client through `explorer.exe`, which is
equivalent to a double click.

Silent start is performed by a PowerShell script: it launches the client through
`explorer.exe` (equivalent to a double click, without inheriting a console), then
uses `IsWindowVisible` and `ShowWindow` from `user32.dll` to hide the client's
main window after it appears, while the app keeps running in the system tray.
The script is written under `%USERPROFILE%\.dsh\scripts\` when silent start is
enabled; its startup and error lines are appended to
`%USERPROFILE%\.dsh\logs\desktop-restart.log`.

The launcher writes `%USERPROFILE%\.dsh\logs\desktop-restart.log`.

## Limits

- Windows desktop only.
- A restart is a forced quit: it skips the client's quit confirmation and
  interrupts running work.
- Sign-in autostart applies to the current user only; the value name is fixed as
  `DeepSeek Harness`, so multiple installations overwrite each other.
- Silent start hides the main window right after it appears, so the window may
  flash briefly at launch; the welcome window shown without configured
  credentials is outside the hiding scope.
- A launch with non-default arguments (for example a custom
  `--user-data-dir`) is not reproduced.

## Uninstall

1. Remove the package from `dsh.profile.bundles` and `dependencies`.
2. Delete the `node_modules/dsh-desktop-restart` junction.
3. To remove the logon entry, disable "Start on sign-in" in Settings, or delete
   `DeepSeek Harness` under
   `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
4. Delete `%USERPROFILE%\.dsh\scripts\dsh-desktop-restart-silent.ps1` and
   `%USERPROFILE%\.dsh\desktop-restart.json`, then restart the client.

## Development

```powershell
node --test
```

Layout:

```
dsh-desktop-restart/
  cordis.patch.yml      # bundle patch: inserts the Host row into the profile
  lib/index.js          # Host: routes, command, restart, autostart and silent start
  lib/client.js         # browser: restart button and settings rows
  test/                 # unit tests
```

## License

MIT
