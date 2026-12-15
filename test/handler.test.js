import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, createAutostartHandler, createHandler } from '../lib/index.js'

/** A request double whose body yields one JSON chunk (or nothing for GET). */
function request(method, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return {
    method,
    headers: { origin: 'http://127.0.0.1:13890' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

/** A response double recording the status and payload. */
function response() {
  return {
    status: 0,
    headers: {},
    payload: undefined,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(body) {
      this.payload = body === undefined ? undefined : JSON.parse(body)
    },
  }
}

/** Run one request against the handler with the Desktop Host argv in place. */
async function call(ctx, method, body) {
  const original = process.argv
  process.argv = ['D:\\DSH-Desktop\\DeepSeek Harness.exe', 'D:\\DSH-Desktop\\resources\\app.asar\\runtime\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js']
  try {
    const req = request(method, body)
    const res = response()
    await createHandler(ctx)(req, res)
    return res
  } finally {
    process.argv = original
  }
}

const quietContext = {
  get: (name) => (name === 'agents' ? { list: () => [] } : name === 'jobs' ? { list: () => [] } : undefined),
}

test('GET reports desktop support and active work', async () => {
  const res = await call(quietContext, 'GET')
  assert.equal(res.status, 200)
  assert.equal(res.payload.ok, true)
  assert.equal(res.payload.desktop, true)
  assert.equal(res.payload.activeTasks, false)
  assert.match(res.payload.executable, /\.exe$/u)
})

test('POST dryRun renders the batch without spawning it', async () => {
  const res = await call(quietContext, 'POST', { dryRun: true, delayMs: 900 })
  assert.equal(res.status, 200)
  assert.equal(res.payload.dryRun, true)
  assert.match(res.payload.batch, /taskkill /u)
  assert.match(res.payload.batch, /ping -n 2 127\.0\.0\.1/u)
})

test('an out-of-range delay is clamped', async () => {
  const high = await call(quietContext, 'POST', { dryRun: true, delayMs: 999999 })
  assert.match(high.payload.batch, /ping -n 6 127\.0\.0\.1/u)
  const low = await call(quietContext, 'POST', { dryRun: true, delayMs: 1 })
  assert.match(low.payload.batch, /ping -n 2 127\.0\.0\.1/u)
})

test('a non-loopback origin is refused', async () => {
  const req = request('POST', { dryRun: true })
  req.headers.origin = 'https://evil.example.com'
  const res = response()
  await createHandler(quietContext)(req, res)
  assert.equal(res.status, 403)
  assert.equal(res.payload.error, 'origin-not-allowed')
})

test('another method is refused', async () => {
  const res = await call(quietContext, 'DELETE')
  assert.equal(res.status, 405)
})

test('apply registers one route and one command', () => {
  const registered = []
  const effects = []
  const ctx = {
    get: () => undefined,
    logger: () => ({ warn: () => {} }),
    inject: (deps, callback) => {
      if (deps.includes('webServer')) {
        callback({
          webServer: { register: (options) => { registered.push(options); return () => {} } },
          effect: (_fn, label) => { effects.push(label) },
        })
      }
      if (deps.includes('commands')) {
        callback({
          commands: { register: (definition) => { registered.push(definition); return () => {} } },
          effect: (_fn, label) => { effects.push(label) },
        })
      }
    },
  }
  apply(ctx)
  assert.equal(registered.length, 3)
  const route = registered.find((item) => item.path === '/api-desktop-restart')
  assert.equal(route.kind, 'exact')
  assert.equal(typeof route.handler, 'function')
  const autostart = registered.find((item) => item.path === '/api-desktop-autostart')
  assert.equal(autostart.kind, 'exact')
  assert.equal(typeof autostart.handler, 'function')
  const command = registered.find((item) => item.name === 'restart-desktop')
  assert.equal(typeof command.handler, 'function')
  assert.equal(effects.length, 3)
})

test('apply survives a context without the web server', () => {
  const ctx = {
    get: () => undefined,
    inject: (deps, callback) => {
      if (deps.includes('commands')) callback({ commands: { register: () => undefined } })
    },
  }
  assert.doesNotThrow(() => apply(ctx))
})

test('a failing route registration is contained', () => {
  const ctx = {
    get: () => undefined,
    logger: () => ({ warn: () => {} }),
    inject: (deps, callback) => {
      if (deps.includes('webServer')) callback({ webServer: { register: () => { throw new Error('boom') } } })
    },
  }
  assert.doesNotThrow(() => apply(ctx))
})

test('the autostart switch refuses a foreign origin and other methods', async () => {
  const foreign = { method: 'POST', headers: { origin: 'https://evil.example.com' }, async *[Symbol.asyncIterator]() {} }
  const refused = response()
  await createAutostartHandler()(foreign, refused)
  assert.equal(refused.status, 403)
  const other = { method: 'DELETE', headers: {}, async *[Symbol.asyncIterator]() {} }
  const notAllowed = response()
  await createAutostartHandler()(other, notAllowed)
  assert.equal(notAllowed.status, 405)
})

test('the autostart switch reports the current entry', async () => {
  const req = { method: 'GET', headers: {}, async *[Symbol.asyncIterator]() {} }
  const res = response()
  const original = process.argv
  process.argv = ['D:\\DeepSeek Harness\\DeepSeek Harness.exe', 'D:\\DeepSeek Harness\\resources\\app.asar\\runtime\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js']
  try {
    await createAutostartHandler()(req, res)
  } finally {
    process.argv = original
  }
  assert.equal(res.status, 200)
  assert.equal(res.payload.ok, true)
  assert.equal(res.payload.supported, true)
  assert.equal(typeof res.payload.enabled, 'boolean')
  assert.equal(typeof res.payload.matches, 'boolean')
  assert.equal(typeof res.payload.silent, 'boolean')
})
