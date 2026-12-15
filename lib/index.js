/**
 * Restart the official DSH desktop client from its own Host process.
 *
 * A plugin runs inside the Desktop Host: the Electron shell spawns that Host
 * with {@code ELECTRON_RUN_AS_NODE=1} and talks Node IPC to it, so a plugin
 * cannot call Electron's {@code app.relaunch()}, and the shell exposes no
 * restart control request. What a plugin can do is what a user would do by
 * hand: quit every desktop process, then launch the executable again.
 *
 * The launcher has to outlive the Host it kills, which rules out an ordinary
 * child process: the shell keeps its backend in a job object, so stopping the
 * Host also stops everything the Host spawned. The launcher is therefore
 * created indirectly. The Host starts a short-lived PowerShell that asks WMI
 * ({@code Win32_Process.Create}) to run a batch file; that process belongs to
 * {@code WmiPrvSE}, not to the Host, so it survives the job teardown, waits a
 * moment, stops every process carrying the client's executable name, waits for
 * them to disappear, then starts the executable from its own directory.
 *
 * The batch runs under the system environment, not the Host's, so the new
 * instance never inherits {@code ELECTRON_RUN_AS_NODE} (which would make it
 * start as a headless Node script instead of the app); the batch clears it
 * anyway for defense in depth.
 *
 * Restarting is the same interruption as quitting by hand: running turns and
 * background jobs stop, the Host reports them interrupted on next load, and
 * every session stays on disk. The route reports that condition so the client
 * can name it instead of hiding it.
 *
 * @module dsh-desktop-restart
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

/** Cordis plugin name. */
export const name = 'desktop-restart'

/** No services are required up front; the route and the command attach when available. */
export const inject = []

/** Host route the client calls. */
const ROUTE = '/api-desktop-restart'

/** The Host entry point in argv, which identifies a Desktop launch. */
const DESKTOP_ENTRY = /dsh-desktop-host[\\/]lib[\\/]index\.js$/u

/** Default wait before the shell is stopped; leaves time for the HTTP reply. */
const DEFAULT_DELAY_MS = 1200

/** Longer wait for the slash command, whose result text is worth seeing first. */
const COMMAND_DELAY_MS = 2500

/** Bounds accepted from a request body. */
const MIN_DELAY_MS = 300
const MAX_DELAY_MS = 5000

/** Log file beside the other harness logs. */
const LOG_FILE = 'desktop-restart.log'

/** Host route for the boot-autostart switch. */
const AUTOSTART_ROUTE = '/api-desktop-autostart'

/** User-logon Run key and value name used by the boot-autostart entry. */
const RUN_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const AUTOSTART_VALUE = 'DeepSeek Harness'

/** File names under the harness home for the silent launcher and its preference. */
const SILENT_SCRIPT_FILE = 'dsh-desktop-restart-silent.ps1'
const PREF_FILE = 'desktop-restart.json'

/** Whether a restart has already been scheduled for this Host lifetime. */
let restartPending = false

/**
 * Whether the current process is the Electron shell's Desktop Host.
 * @param argv - argument vector to inspect, defaulting to this process's.
 * @returns true when the Host entry point identifies a Desktop launch.
 */
export function isDesktopHost(argv = process.argv) {
  return argv.some((arg) => typeof arg === 'string' && DESKTOP_ENTRY.test(arg))
}

/**
 * The desktop executable this Host was spawned from.
 * @param platform - platform name, injected for tests.
 * @param execPath - executable path, injected for tests.
 * @returns the executable path on Windows, otherwise undefined.
 */
export function desktopExecutable(platform = process.platform, execPath = process.execPath) {
  if (platform !== 'win32') return undefined
  if (typeof execPath !== 'string' || execPath === '') return undefined
  return /\.exe$/iu.test(execPath) ? execPath : undefined
}

/**
 * Render the batch file the WMI-created process runs. It is ASCII only so the
 * console code page cannot mangle it.
 * @param options - executable, log path and delay.
 * @returns batch file contents with CRLF line endings.
 */
export function buildRestartBatch(options) {
  const { exe, logPath, delaySeconds = 2 } = options
  const seconds = Number.isSafeInteger(delaySeconds) && delaySeconds >= 0 ? delaySeconds : 2
  const processName = basename(exe)
  const exeDir = dirname(exe)
  const logDir = dirname(logPath)
  return [
    '@echo off',
    'setlocal EnableExtensions',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "DSH_EXE=' + exe + '"',
    'set "DSH_DIR=' + exeDir + '"',
    'set "DSH_LOG=' + logPath + '"',
    'if not exist "' + logDir + '" mkdir "' + logDir + '" >nul 2>&1',
    '>>"%DSH_LOG%" echo [%DATE% %TIME%] restart requested',
    'ping -n ' + String(seconds + 1) + ' 127.0.0.1 >nul',
    '>>"%DSH_LOG%" echo [%DATE% %TIME%] stopping ' + processName,
    'taskkill /F /IM "' + processName + '" >nul 2>&1',
    'set /a tries=0',
    ':wait',
    'ping -n 2 127.0.0.1 >nul',
    'set /a tries+=1',
    'tasklist /FI "IMAGENAME eq ' + processName + '" 2>nul | find /I "' + processName + '" >nul',
    'if not errorlevel 1 if %tries% lss 25 goto wait',
    '>>"%DSH_LOG%" echo [%DATE% %TIME%] launching ' + processName,
    'cd /d "%DSH_DIR%"',
    'if exist "%DSH_EXE%" (explorer.exe "%DSH_EXE%") else (>>"%DSH_LOG%" echo missing executable)',
    '>>"%DSH_LOG%" echo [%DATE% %TIME%] relaunched',
    'del "%~f0" >nul 2>&1',
    'exit /b 0',
  ].join('\r\n')
}

/**
 * Build the WMI invocation that starts the batch outside the Host's job.
 * @param commandLine - process command line WMI should create.
 * @returns a PowerShell statement for {@code -EncodedCommand}.
 */
export function buildWmiCommand(commandLine) {
  const quoted = String(commandLine).replace(/'/gu, "''")
  return "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '" + quoted + "' }"
}

/**
 * Resolve the Windows PowerShell executable.
 * @param env - environment used for the Windows directory.
 * @returns an absolute path when present, otherwise the bare command.
 */
export function resolvePowerShell(env = process.env) {
  const root = env.SystemRoot || env.windir || 'C:\\Windows'
  const candidate = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(candidate) ? candidate : 'powershell.exe'
}


/**
 * Log file path under the harness home.
 * @param env - environment providing DSH_HOME.
 * @returns an absolute path.
 */
export function defaultLogPath(env = process.env) {
  const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '' ? env.DSH_HOME : join(homedir(), '.dsh')
  return join(home, 'logs', LOG_FILE)
}

/**
 * Resolve the harness home used for files this plugin owns.
 * @param env - environment providing DSH_HOME.
 * @returns an absolute directory path.
 */
export function harnessHome(env = process.env) {
  return typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '' ? env.DSH_HOME : join(homedir(), '.dsh')
}

/**
 * Path of the script that performs a silent sign-in launch.
 * @param env - environment providing DSH_HOME.
 * @returns an absolute path.
 */
export function silentScriptPath(env = process.env) {
  return join(harnessHome(env), 'scripts', SILENT_SCRIPT_FILE)
}

/** Path of the plugin's small preference file. */
function preferencePath(env = process.env) {
  return join(harnessHome(env), PREF_FILE)
}

/**
 * Read the silent-start preference.
 * @param env - environment providing DSH_HOME.
 * @returns the stored preference; false when absent or unreadable.
 */
export function readPreferences(env = process.env) {
  try {
    const value = JSON.parse(readFileSync(preferencePath(env), 'utf8'))
    return { silent: value?.silent === true }
  } catch {
    return { silent: false }
  }
}

/**
 * Persist the silent-start preference.
 * @param preferences - preference values to store.
 * @param env - environment providing DSH_HOME.
 */
export function writePreferences(preferences, env = process.env) {
  const file = preferencePath(env)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ silent: preferences?.silent === true }, null, 2) + '\n', 'utf8')
}

/**
 * Render the PowerShell script the Run entry executes for a silent start.
 * The script launches the client, waits until its main window is visible,
 * then hides that window so the app stays in the system tray.
 * @param exe - desktop executable path.
 * @returns PowerShell script contents.
 */
export function buildSilentStartScript(exe, options = {}) {
  const quote = (value) => String(value).replace(/'/gu, "''")
  const processName = basename(exe).replace(/\.exe$/iu, '')
  const logPath = typeof options.logPath === 'string' && options.logPath !== '' ? options.logPath : ''
  return [
    "$ErrorActionPreference = 'Continue'",
    '$log = ' + "'" + quote(logPath) + "'",
    'function Write-Log([string] $text) {',
    "  if ($log -ne '') { Add-Content -LiteralPath $log -Value ('[' + (Get-Date -Format o) + '] silent: ' + $text) -Encoding UTF8 -ErrorAction SilentlyContinue }",
    '}',
    'try {',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class DshWindow {',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '}',
    '"@ -ErrorAction Stop',
    "$exe = '" + quote(exe) + "'",
    "$existing = @(Get-Process -Name '" + quote(processName) + "' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)",
    "Write-Log ('existing ' + $existing.Count)",
    "Start-Process -FilePath 'explorer.exe' -ArgumentList ('\"' + $exe + '\"')",
    "Write-Log 'launch requested'",
    '$hiddenUntil = $null',
    '$hidden = $false',
    '$deadline = (Get-Date).AddSeconds(45)',
    'while ((Get-Date) -lt $deadline) {',
    "  $p = Get-Process -Name '" + quote(processName) + "' -ErrorAction SilentlyContinue | Where-Object { $existing -notcontains $_.Id -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    '  if ($p -and [DshWindow]::IsWindowVisible($p.MainWindowHandle)) {',
    '    [void][DshWindow]::ShowWindow($p.MainWindowHandle, 0)',
    '    if (-not $hidden) { $hidden = $true; Write-Log (\'hidden pid \' + $p.Id) }',
    '    if ($null -eq $hiddenUntil) { $hiddenUntil = (Get-Date).AddSeconds(6) }',
    '  }',
    '  if ($null -ne $hiddenUntil -and (Get-Date) -ge $hiddenUntil) { break }',
    '  Start-Sleep -Milliseconds 150',
    '}',
    "if (-not $hidden) { Write-Log 'window not found within timeout' }",
    '} catch { Write-Log (\'error \' + $_.Exception.Message) }',
  ].join('\r\n')
}

/**
 * Write the batch file and ask WMI to run it.
 * @param options - executable, delay, log path, environment and injection seams.
 * @returns the spawned one-shot launcher and the batch path.
 */
export function scheduleRestart(options) {
  const {
    exe,
    delayMs = DEFAULT_DELAY_MS,
    logPath = defaultLogPath(),
    env = process.env,
    spawnImpl = spawn,
    writeFile = writeFileSync,
    tempDir = tmpdir(),
  } = options
  const seconds = Math.max(1, Math.round(delayMs / 1000))
  const batchPath = join(tempDir, 'dsh-desktop-restart-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.cmd')
  mkdirSync(dirname(batchPath), { recursive: true })
  writeFile(batchPath, buildRestartBatch({ exe, logPath, delaySeconds: seconds }), 'ascii')
  const wmiCommand = "$ProgressPreference='SilentlyContinue'; " + buildWmiCommand('cmd.exe /c call "' + batchPath + '"') + ' | Select-Object ProcessId,ReturnValue | ConvertTo-Json -Compress'
  const encoded = Buffer.from(wmiCommand, 'utf16le').toString('base64')
  const child = spawnImpl(resolvePowerShell(env), [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encoded,
  ], {
    cwd: dirname(exe),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env },
  })
  let stdout = ''
  let stderr = ''
  try {
    if (typeof child.stdout?.on === 'function') child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-4000) })
    if (typeof child.stderr?.on === 'function') child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
    child.stdout?.resume?.()
    child.stderr?.resume?.()
  } catch {
    // Draining is best effort; the launcher exits either way.
  }
  child.on('exit', (code) => {
    let failed = typeof code === 'number' && code !== 0
    try {
      const parsed = JSON.parse(stdout.trim())
      if (parsed && typeof parsed === 'object' && 'ReturnValue' in parsed && parsed.ReturnValue !== 0) failed = true
    } catch {
      // No JSON output means the launcher did not report a WMI result.
    }
    if (failed || stderr.trim() !== '') {
      try {
        appendFileSync(logPath, '[' + new Date().toISOString() + '] wmi launcher error (code ' + String(code) + '): ' + (stderr.trim() || stdout.trim()).slice(0, 1000) + '\n')
      } catch {
        // Logging must not break the restart path.
      }
      if (failed) restartPending = false
    }
  })
  child.unref()
  return { child, batchPath }
}

/**
 * Whether stopping the Host now would interrupt running work.
 * @param ctx - plugin context.
 * @returns true when an agent, queued inbox items, or a background job is live.
 */
export function hasActiveTasks(ctx) {
  try {
    const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : undefined
    if (agents === undefined) return false
    const list = typeof agents.list === 'function' ? agents.list() : []
    const busyAgent = list.some((agent) => agent?.status === 'running'
      || (agent?.inbox?.nextTurn?.length ?? 0) > 0
      || (agent?.inbox?.nextStep?.length ?? 0) > 0)
    if (busyAgent) return true
    const jobs = typeof ctx?.get === 'function' ? ctx.get('jobs') : undefined
    if (jobs === undefined || typeof jobs.list !== 'function') return false
    return [undefined, ...list].some((agent) => (jobs.list(agent?.id) ?? []).some((job) => job?.status === 'running' || job?.status === 'stopping'))
  } catch {
    return false
  }
}

/**
 * Accept only loopback origins for a restart request.
 * @param origin - Origin header value.
 * @returns true for a same-machine browser origin.
 */
export function isLoopbackOrigin(origin) {
  if (typeof origin !== 'string' || origin === '') return false
  try {
    const host = new URL(origin).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/** Bound a caller-supplied delay. */
function clampDelay(value) {
  if (!Number.isFinite(value)) return DEFAULT_DELAY_MS
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(value)))
}

/** Read a small JSON body; an absent or malformed body reads as an empty object. */
async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > 16 * 1024) throw new Error('Request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const value = JSON.parse(text)
  return value !== null && typeof value === 'object' ? value : {}
}

/** Report a warning without letting a logger difference fail plugin startup. */
function warn(ctx, message, error) {
  try {
    const logger = typeof ctx?.logger === 'function' ? ctx.logger('desktop-restart') : ctx?.logger
    logger?.warn?.(message, error)
  } catch {
    // Logging must never decide whether the plugin loads.
  }
}

/** Release a registration when the owning context offers lifetime tracking. */
function own(context, dispose, label) {
  if (typeof dispose !== 'function' || typeof context?.effect !== 'function') return
  try {
    context.effect(() => () => dispose(), label)
  } catch {
    // A registration that already outlives the call is better than a failed plugin.
  }
}

/**
 * Render the PowerShell probe or mutation for the user-logon Run entry.
 * @param action - read, enable or disable.
 * @returns a script for \`-EncodedCommand\`.
 */
export function buildAutostartScript(action) {
  const header = [
    "$ErrorActionPreference = 'Stop'",
    "$key = '" + RUN_KEY + "'",
    "$name = '" + AUTOSTART_VALUE + "'",
  ]
  if (action === 'enable') {
    return header.concat([
      `if ($env:DSH_AUTOSTART_SILENT -eq '1') {`,
      `  $value = '"' + $env:DSH_AUTOSTART_POWERSHELL + '" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $env:DSH_AUTOSTART_SCRIPT + '"'`,
      '} else {',
      `  $value = '"' + $env:DSH_AUTOSTART_EXE + '"'`,
      '}',
      "Set-ItemProperty -LiteralPath $key -Name $name -Value $value",
      "Write-Output 'state=on'",
    ]).join('\r\n')
  }
  if (action === 'disable') {
    return header.concat([
      "Remove-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue",
      "Write-Output 'state=off'",
    ]).join('\r\n')
  }
  return header.concat([
    "$value = (Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue).$name",
    "if ($null -eq $value) { Write-Output 'state=off' } else { Write-Output 'state=on'; Write-Output ('value=' + $value) }",
  ]).join('\r\n')
}

/**
 * Parse the probe output into the switch state.
 * @param output - PowerShell stdout.
 * @param exe - desktop executable path the entry should name.
 * @returns enabled state, stored command and whether it names this executable.
 */
export function parseAutostartState(output, exe, silentScript) {
  const text = String(output)
  const enabled = /(?:^|\r?\n)state=on(?:\r?\n|$)/u.test(text)
  const match = text.match(/value=(.+)/u)
  const command = match === null ? '' : match[1].trim()
  const normalized = command.replace(/^"|"$/gu, '').trim()
  const silent = enabled && typeof silentScript === 'string' && silentScript !== ''
    && command.toLowerCase().includes(silentScript.toLowerCase())
  const matches = enabled && (silent || (typeof exe === 'string' && normalized.toLowerCase() === exe.toLowerCase()))
  return { enabled, command, matches, silent }
}

/** Run one PowerShell script and collect its output. */
export function runPowerShell(script, env = process.env) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(resolvePowerShell(env), [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...env } })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/**
 * Read the current boot-autostart entry.
 * @param exe - desktop executable path.
 * @param env - environment for the PowerShell launch.
 * @returns parsed state.
 */
export async function readAutostartState(exe, env = process.env, scriptPath = silentScriptPath(env)) {
  const result = await runPowerShell(buildAutostartScript('read'), env)
  if (result.code !== 0) throw new Error(result.stderr.trim() || 'autostart read failed')
  return parseAutostartState(result.stdout, exe, scriptPath)
}

/**
 * Enable or disable the boot-autostart entry.
 * @param exe - desktop executable path.
 * @param enabled - desired state.
 * @param env - environment for the PowerShell launch.
 * @returns the state read back afterwards.
 */
export async function setAutostartState(exe, enabled, env = process.env, options = {}) {
  const prefs = options.silent === undefined ? readPreferences(env) : { silent: options.silent === true }
  const scriptPath = silentScriptPath(env)
  if (enabled && prefs.silent) {
    mkdirSync(dirname(scriptPath), { recursive: true })
    writeFileSync(scriptPath, buildSilentStartScript(exe, { logPath: defaultLogPath(env) }), 'utf8')
  }
  const result = await runPowerShell(buildAutostartScript(enabled ? 'enable' : 'disable'), {
    ...env,
    DSH_AUTOSTART_EXE: exe,
    DSH_AUTOSTART_SILENT: prefs.silent ? '1' : '0',
    DSH_AUTOSTART_SCRIPT: scriptPath,
    DSH_AUTOSTART_POWERSHELL: resolvePowerShell(env),
  })
  if (result.code !== 0) throw new Error(result.stderr.trim() || 'autostart write failed')
  return readAutostartState(exe, env, scriptPath)
}

/**
 * Build the boot-autostart request handler.
 * @param env - environment for the PowerShell launch.
 * @returns an HTTP handler for the Host web server.
 */
export function createAutostartHandler(env = process.env) {
  return async (req, res) => {
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }
    const reply = (status, payload) => {
      res.writeHead(status, headers)
      res.end(JSON.stringify(payload))
    }
    try {
      if (req.method !== 'GET' && req.method !== 'POST') return reply(405, { ok: false, error: 'method-not-allowed' })
      const origin = req.headers.origin
      if (origin !== undefined && !isLoopbackOrigin(origin)) return reply(403, { ok: false, error: 'origin-not-allowed' })
      if (!isDesktopHost()) return reply(200, { ok: true, desktop: false, supported: false })
      const exe = desktopExecutable()
      if (exe === undefined) return reply(409, { ok: false, error: 'desktop-only' })
      const scriptPath = silentScriptPath(env)
      const preferences = readPreferences(env)
      if (req.method === 'GET') {
        const state = await readAutostartState(exe, env, scriptPath)
        return reply(200, { ok: true, supported: true, executable: basename(exe), ...state, silent: state.enabled ? state.silent : preferences.silent })
      }
      const body = await readJson(req)
      const hasEnabled = typeof body.enabled === 'boolean'
      const hasSilent = typeof body.silent === 'boolean'
      if (!hasEnabled && !hasSilent) return reply(400, { ok: false, error: 'invalid-enabled' })
      const nextPrefs = { silent: hasSilent ? body.silent : preferences.silent }
      if (hasSilent) writePreferences(nextPrefs, env)
      if (hasEnabled) {
        await setAutostartState(exe, body.enabled, env, { silent: nextPrefs.silent })
      } else if (hasSilent) {
        const current = await readAutostartState(exe, env, scriptPath)
        if (current.enabled && current.matches) await setAutostartState(exe, true, env, { silent: nextPrefs.silent })
      }
      const state = await readAutostartState(exe, env, scriptPath)
      return reply(200, { ok: true, supported: true, executable: basename(exe), ...state, silent: state.enabled ? state.silent : nextPrefs.silent })
    } catch (error) {
      return reply(500, { ok: false, error: 'autostart-failed', message: String(error?.message ?? error) })
    }
  }
}

/**
 * Build the request handler.
 * @param ctx - plugin context, used to report active work.
 * @returns an HTTP handler for the Host web server.
 */
export function createHandler(ctx) {
  return async (req, res) => {
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }
    const reply = (status, payload) => {
      res.writeHead(status, headers)
      res.end(JSON.stringify(payload))
    }
    try {
      if (req.method !== 'GET' && req.method !== 'POST') return reply(405, { ok: false, error: 'method-not-allowed' })
      const origin = req.headers.origin
      if (origin !== undefined && !isLoopbackOrigin(origin)) return reply(403, { ok: false, error: 'origin-not-allowed' })
      if (!isDesktopHost()) return reply(200, { ok: true, desktop: false, pending: restartPending })
      const exe = desktopExecutable()
      if (exe === undefined) return reply(409, { ok: false, error: 'desktop-only' })
      if (req.method === 'GET') {
        return reply(200, {
          ok: true,
          desktop: true,
          executable: basename(exe),
          activeTasks: hasActiveTasks(ctx),
          pending: restartPending,
        })
      }
      const body = await readJson(req)
      const delayMs = clampDelay(body.delayMs)
      if (body.dryRun === true) {
        return reply(200, {
          ok: true,
          dryRun: true,
          delayMs,
          executable: basename(exe),
          batch: buildRestartBatch({ exe, logPath: defaultLogPath(), delaySeconds: Math.max(1, Math.round(delayMs / 1000)) }),
        })
      }
      if (restartPending) return reply(409, { ok: false, error: 'pending' })
      restartPending = true
      try {
        scheduleRestart({ exe, delayMs })
      } catch (error) {
        restartPending = false
        return reply(500, { ok: false, error: 'spawn-failed', message: String(error?.message ?? error) })
      }
      return reply(202, { ok: true, scheduled: true, delayMs, activeTasks: hasActiveTasks(ctx) })
    } catch (error) {
      return reply(400, { ok: false, error: 'bad-request', message: String(error?.message ?? error) })
    }
  }
}

/**
 * Install the route and the restart command on the owning Host context.
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    try {
      const dispose = webCtx.webServer.register({ kind: 'exact', path: ROUTE, handler: createHandler(ctx) })
      own(webCtx, dispose, 'desktop-restart: route')
      const autostartDispose = webCtx.webServer.register({ kind: 'exact', path: AUTOSTART_ROUTE, handler: createAutostartHandler() })
      own(webCtx, autostartDispose, 'desktop-restart: autostart route')
    } catch (error) {
      warn(ctx, 'desktop-restart: route registration failed', error)
    }
  })
  ctx.inject(['commands'], (commandCtx) => {
    try {
      const dispose = commandCtx.commands.register({
        name: 'restart-desktop',
        description: 'Restart the DSH desktop client | 重启 DSH 桌面客户端',
        handler: async () => {
          if (!isDesktopHost()) return { kind: 'error', text: '重启仅适用于 DSH 桌面客户端。' }
          const exe = desktopExecutable()
          if (exe === undefined) return { kind: 'error', text: '仅支持 Windows 桌面客户端。' }
          if (restartPending) return { kind: 'error', text: '重启请求已在进行中。' }
          restartPending = true
          try {
            scheduleRestart({ exe, delayMs: COMMAND_DELAY_MS })
          } catch (error) {
            restartPending = false
            return { kind: 'error', text: '无法启动重启：' + String(error?.message ?? error) }
          }
          return { kind: 'success', text: '桌面客户端将在 2 秒后重启。' }
        },
      })
      own(commandCtx, dispose, 'desktop-restart: command')
    } catch (error) {
      warn(ctx, 'desktop-restart: command registration failed', error)
    }
  })
}
