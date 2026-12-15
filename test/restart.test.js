import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildAutostartScript,
  buildRestartBatch,
  buildSilentStartScript,
  buildWmiCommand,
  defaultLogPath,
  desktopExecutable,
  hasActiveTasks,
  isDesktopHost,
  isLoopbackOrigin,
  parseAutostartState,
  readPreferences,
  scheduleRestart,
  silentScriptPath,
  writePreferences,
} from '../lib/index.js'

const EXE = 'D:\\DSH-Desktop\\DeepSeek Harness.exe'
const LOG = 'C:\\Users\\yuan2\\.dsh\\logs\\desktop-restart.log'

test('only the Desktop Host entry point counts as a desktop launch', () => {
  assert.equal(isDesktopHost([
    'D:\\DSH-Desktop\\DeepSeek Harness.exe',
    'D:\\DSH-Desktop\\resources\\app.asar\\runtime\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js',
  ]), true)
  assert.equal(isDesktopHost(['C:\\node.exe', 'C:\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\cli.js']), false)
  assert.equal(isDesktopHost([]), false)
  assert.equal(isDesktopHost(['x', 42, null]), false)
})

test('the executable must be a Windows .exe', () => {
  assert.equal(desktopExecutable('win32', EXE), EXE)
  assert.equal(desktopExecutable('win32', 'C:\\Program Files\\nodejs\\node.exe'), 'C:\\Program Files\\nodejs\\node.exe')
  assert.equal(desktopExecutable('win32', 'C:\\tools\\node'), undefined)
  assert.equal(desktopExecutable('darwin', '/Applications/DeepSeek Harness.app'), undefined)
  assert.equal(desktopExecutable('win32', ''), undefined)
})

test('the batch stops every client process and starts it again', () => {
  const batch = buildRestartBatch({ exe: EXE, logPath: LOG, delaySeconds: 2 })
  assert.match(batch, /taskkill \/F \/IM "DeepSeek Harness\.exe"/u)
  assert.match(batch, /explorer\.exe "%DSH_EXE%"/u)
  assert.match(batch, /cd \/d "%DSH_DIR%"/u)
  assert.match(batch, /ping -n 3 127\.0\.0\.1 >nul/u)
  assert.match(batch, /set "ELECTRON_RUN_AS_NODE="/u)
  assert.match(batch, /desktop-restart\.log/u)
  assert.match(batch, /del "%~f0"/u)
  assert.doesNotMatch(batch, /start "" "%DSH_EXE%"/u)
  assert.doesNotMatch(batch, /[^\x00-\x7F]/u)
  assert.match(batch, /\r\n/u)
})

test('the WMI command quotes single quotes for PowerShell', () => {
  const command = buildWmiCommand("cmd.exe /c call \"C:\\a'b\\x.cmd\"")
  assert.match(command, /^Invoke-CimMethod -ClassName Win32_Process -MethodName Create/u)
  assert.match(command, /C:\\a''b\\x\.cmd/u)
})

test('the launcher goes through WMI and encodes the command', () => {
  const writes = []
  const spawns = []
  const fakeChild = {
    stdout: { resume() {} },
    stderr: { resume() {} },
    on() {},
    unref() {},
  }
  const result = scheduleRestart({
    exe: EXE,
    delayMs: 1500,
    logPath: LOG,
    tempDir: tmpdir(),
    writeFile: (...args) => { writes.push(args) },
    spawnImpl: (...args) => { spawns.push(args); return fakeChild },
  })
  assert.equal(writes.length, 1)
  assert.equal(writes[0][2], 'ascii')
  assert.match(writes[0][1], /taskkill /u)
  assert.equal(spawns.length, 1)
  const args = spawns[0][1]
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
  const decoded = Buffer.from(args[5], 'base64').toString('utf16le')
  assert.match(decoded, /Invoke-CimMethod/u)
  assert.ok(decoded.includes(result.batchPath))
  assert.equal(spawns[0][2].windowsHide, true)
  assert.equal(spawns[0][2].detached, undefined)
})

test('only loopback origins are accepted', () => {
  assert.equal(isLoopbackOrigin('http://127.0.0.1:13890'), true)
  assert.equal(isLoopbackOrigin('http://localhost:13890'), true)
  assert.equal(isLoopbackOrigin('http://[::1]:13890'), true)
  assert.equal(isLoopbackOrigin('https://example.com'), false)
  assert.equal(isLoopbackOrigin(''), false)
  assert.equal(isLoopbackOrigin('not a url'), false)
})

test('active work is reported when an agent, inbox or job is live', () => {
  const jobs = { list: (agent) => (agent === undefined ? [{ status: 'running' }] : []) }
  const quiet = { get: (name) => (name === 'agents' ? { list: () => [] } : name === 'jobs' ? { list: () => [] } : undefined) }
  assert.equal(hasActiveTasks(quiet), false)
  const running = { get: (name) => (name === 'agents' ? { list: () => [{ status: 'running' }] } : undefined) }
  assert.equal(hasActiveTasks(running), true)
  const queued = { get: (name) => (name === 'agents' ? { list: () => [{ status: 'idle', inbox: { nextTurn: ['x'] } }] } : undefined) }
  assert.equal(hasActiveTasks(queued), true)
  const withJobs = { get: (name) => (name === 'agents' ? { list: () => [{ status: 'idle' }] } : name === 'jobs' ? jobs : undefined) }
  assert.equal(hasActiveTasks(withJobs), true)
  assert.equal(hasActiveTasks({}), false)
  assert.equal(hasActiveTasks(undefined), false)
})

test('the default log sits under the harness home', () => {
  assert.equal(defaultLogPath({ DSH_HOME: 'C:\\Users\\yuan2\\.dsh' }), LOG)
  assert.match(defaultLogPath({}), /desktop-restart\.log$/u)
})

test('the autostart scripts read, enable and disable the Run entry', () => {
  const read = buildAutostartScript('read')
  assert.match(read, /Get-ItemProperty/u)
  assert.match(read, /state=off/u)
  assert.match(read, /Run/u)
  const enable = buildAutostartScript('enable')
  assert.match(enable, /Set-ItemProperty/u)
  assert.match(enable, /DSH_AUTOSTART_EXE/u)
  assert.match(enable, /DSH_AUTOSTART_SILENT/u)
  assert.match(enable, /DSH_AUTOSTART_POWERSHELL/u)
  assert.match(enable, /DSH_AUTOSTART_SCRIPT/u)
  assert.match(enable, /state=on/u)
  const disable = buildAutostartScript('disable')
  assert.match(disable, /Remove-ItemProperty/u)
  assert.match(disable, /state=off/u)
})

test('the autostart probe output parses into a switch state', () => {
  const exe = 'D:\\DeepSeek Harness\\DeepSeek Harness.exe'
  assert.deepEqual(parseAutostartState('state=off\r\n', exe), { enabled: false, command: '', matches: false, silent: false })
  assert.deepEqual(
    parseAutostartState('state=on\r\nvalue="D:\\DeepSeek Harness\\DeepSeek Harness.exe"\r\n', exe),
    { enabled: true, command: '"D:\\DeepSeek Harness\\DeepSeek Harness.exe"', matches: true, silent: false },
  )
  const stale = parseAutostartState('state=on\r\nvalue="D:\\Old\\DeepSeek Harness.exe"\r\n', exe)
  assert.equal(stale.enabled, true)
  assert.equal(stale.matches, false)
  assert.equal(parseAutostartState('', exe).enabled, false)

  const script = 'C:\\Users\\yuan2\\.dsh\\scripts\\dsh-desktop-restart-silent.ps1'
  const silent = parseAutostartState('state=on\r\nvalue="C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + script + '"\r\n', exe, script)
  assert.equal(silent.enabled, true)
  assert.equal(silent.silent, true)
  assert.equal(silent.matches, true)
  const normal = parseAutostartState('state=on\r\nvalue="D:\\DeepSeek Harness\\DeepSeek Harness.exe"\r\n', exe, script)
  assert.equal(normal.silent, false)
})

test('the silent start script launches through Explorer and hides only a new window', () => {
  const script = buildSilentStartScript('D:\\DeepSeek Harness\\DeepSeek Harness.exe')
  assert.match(script, /ShowWindow/u)
  assert.match(script, /IsWindowVisible/u)
  assert.match(script, /Start-Process -FilePath 'explorer\.exe'/u)
  assert.match(script, /\$existing -notcontains \$_.Id/u)
  assert.match(script, /Get-Process -Name 'DeepSeek Harness'/u)
  assert.match(script, /ShowWindow\(\$p\.MainWindowHandle, 0\)/u)
  assert.doesNotMatch(script, /Start-Process -FilePath 'D:/u)
  const logged = buildSilentStartScript('D:\\DeepSeek Harness\\DeepSeek Harness.exe', { logPath: 'C:\\Users\\yuan2\\.dsh\\logs\\desktop-restart.log' })
  assert.match(logged, /Write-Log/u)
  assert.match(logged, /catch \{ Write-Log/u)
})

test('the silent preference is stored under the harness home', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-restart-test-'))
  const env = { DSH_HOME: home }
  try {
    assert.equal(readPreferences(env).silent, false)
    assert.equal(silentScriptPath(env), join(home, 'scripts', 'dsh-desktop-restart-silent.ps1'))
    writePreferences({ silent: true }, env)
    assert.equal(readPreferences(env).silent, true)
    writePreferences({ silent: false }, env)
    assert.equal(readPreferences(env).silent, false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
