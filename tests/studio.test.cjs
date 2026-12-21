const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { studio, isStudioLink } = require('../src/shared/studio.ts')
const { configureUpdates } = require('../src/main/updates.ts')

test('all launcher links open the new Studio host directly', () => {
  const base = 'https://studio.livooth.com/home'
  assert.equal(studio.login, base + '#games/launcher-login')
  assert.equal(studio.account, base + '#account')
  assert.equal(studio.detail('pc-1'), base + '#games/detail/pc-1')
  assert.equal(studio.play('game-1'), base + '#games/play/game-1')
  assert.equal(studio.landing, 'https://studio.livooth.com/')
  for (const url of [
    studio.login,
    studio.account,
    studio.landing,
    studio.detail('test'),
    studio.play('test')
  ]) {
    assert.ok(isStudioLink(url))
  }
  assert.equal(isStudioLink('https://studio.livoothgames.com/'), false)
  assert.equal(isStudioLink('https://example.org/home'), false)
})

test('download on startup, remember status across sign-in, restart only on idle or quit', async () => {
  const updater = new EventEmitter()
  let checks = 0,
    installs = 0,
    playing = false
  const messages = []
  updater.checkForUpdates = async () => {
    checks++
    updater.emit('update-available')
    return { downloadPromise: Promise.resolve() }
  }
  updater.quitAndInstall = () => {
    installs++
  }
  const updates = configureUpdates(
    updater,
    () => playing,
    (value) => messages.push(value)
  )
  assert.equal(updater.autoDownload, true)
  assert.equal(updater.autoInstallOnAppQuit, true)
  await Promise.all([updates.check(), updates.check()])
  assert.equal(checks, 1)
  updater.emit('download-progress', { percent: 70 })
  assert.match(updates.current(), /70%/)
  updates.install()
  assert.equal(installs, 0)
  playing = true
  updater.emit('update-downloaded')
  assert.equal(messages.at(-1), 'Update will install on exit')
  updates.install()
  assert.equal(installs, 0)
  playing = false
  updates.notify()
  assert.equal(messages.at(-1), 'Update Ready!')
  assert.equal(updates.current(), 'Update Ready!')
  await updates.check()
  assert.equal(checks, 1)
  assert.equal(installs, 0)
  updates.install()
  assert.equal(installs, 1)
})

test('skip busy checks and recover from an interrupted download without locking play', async () => {
  const updater = new EventEmitter()
  let playing = true,
    checks = 0
  updater.checkForUpdates = async () => {
    checks++
    updater.emit('update-available')
    return { downloadPromise: Promise.reject(new Error('offline')) }
  }
  const updates = configureUpdates(
    updater,
    () => playing,
    () => {}
  )
  await updates.check()
  assert.equal(checks, 0)
  playing = false
  await updates.check()
  assert.equal(updates.current(), '')
  await updates.check()
  assert.equal(checks, 2)
  updater.emit('error', new Error('offline'))
  assert.equal(updates.current(), '')
})

const { request, parseLaunch, Denied } = require('../src/main/session.ts')
test('reject legacy sign-ins before any network request and only transmit scoped fields', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options })
    return { ok: true, json: async () => ({}) }
  })
  const session = 'lv1.test.launcher'
  const old = 'obsolete-key'
  assert.throws(() => parseLaunch('livooth://auth?code=lv1.test.code&apiKey=' + old))
  assert.throws(() => parseLaunch('livooth://launch?code=lv1.test.code&gameId=a&gameId=b'))
  for (const name of ['login', 'games', 'library', 'download-url', 'sdk-session']) {
    await assert.rejects(request(name, old), Denied)
    await assert.rejects(request(name), Denied)
  }
  await assert.rejects(request('exchange', undefined, { code: old }), Denied)
  await assert.rejects(request('login?apiKey=' + old, session), Denied)
  assert.equal(calls.length, 0)
  await request('exchange', undefined, { code: 'lv1.test.code', apiKey: old })
  assert.equal(calls[0].headers['X-API-Key'], undefined)
  await request('login', session)
  await request('library', session)
  await request('games', session)
  await request('download-url', session, { gameId: 'a', apiKey: old })
  await request('sdk-session', session, { gameId: 'a', tiktokId: 'host', apiKey: old })
  assert.equal(calls.length, 6)
  assert.ok(!JSON.stringify(calls).includes(old))
  for (const call of calls.slice(1)) {
    assert.equal(call.headers['X-API-Key'], session)
    assert.equal(call.cache, 'no-store')
    assert.equal(call.redirect, 'error')
    assert.equal(call.credentials, 'omit')
    assert.equal(new URL(call.url).search, '')
    assert.ok(!String(call.body).includes(session))
  }
})
