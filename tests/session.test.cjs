const { test } = require('node:test')
const assert = require('node:assert/strict')
const { PassThrough } = require('node:stream')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const {
  parseLaunch,
  exchange,
  grant,
  Denied,
  signedURL,
  gamePipe
} = require('../src/main/session.ts')
const session = 'lv1.test.launcher'
const code = 'lv1.test.single'
const token = 'lv1.test.native'
const lease = {
  type: 'session',
  token,
  gameId: 'abc',
  tiktokId: 'host',
  expiresAt: 899000,
  renewAt: 600000
}
test('strict Studio deep links and signed download hosts', () => {
  assert.deepEqual(parseLaunch('livooth://auth?code=' + code), { code, gameId: null })
  assert.equal(parseLaunch('livooth://launch?code=' + code + '&gameId=abc').gameId, 'abc')
  for (const value of [
    'auth?key=x',
    'launch?gameId=..&code=' + code,
    'auth?code=x',
    'auth?code=' + code + '&code=' + code
  ])
    assert.throws(() => parseLaunch('livooth://' + value))
  assert.throws(() => signedURL('https://example.org/archive'))
  assert.throws(() => signedURL('http://auth.livoothgames.com/file'))
})
test('only scoped ID and game reach the grant API', async () => {
  assert.equal(
    await exchange(code, async (...params) => {
      assert.deepEqual(params, ['exchange', undefined, { code }])
      return { session, expiresIn: 86400 }
    }),
    session
  )
  const first = await grant(session, 'abc', '@Host', async (...params) => {
    assert.deepEqual(params, ['sdk-session', session, { gameId: 'abc', tiktokId: 'host' }])
    return { token, expiresIn: 900, refreshAfter: 600 }
  })
  assert.equal(first.token, token)
  await assert.rejects(grant(session, '../x', 'host'), Denied)
  await assert.rejects(grant(session, 'abc', ' '), Denied)
})
test('renewal, outage retry and revocation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 })
  const pipe = new PassThrough()
  const seen = []
  pipe.on('data', (b) => seen.push(JSON.parse(b)))
  let count = 0,
    revoked = 0
  gamePipe(
    pipe,
    lease,
    async () => {
      if (++count === 1) throw new Error()
      if (count === 2)
        return { ...lease, token: 'lv1.test.second', expiresAt: 1500000, renewAt: 1200000 }
      throw new Denied()
    },
    () => revoked++
  )
  for (const delta of [600000, 15000, 585000]) {
    t.mock.timers.tick(delta)
    await Promise.resolve()
  }
  assert.deepEqual(
    seen.map((x) => x.token),
    [token, 'lv1.test.second']
  )
  assert.equal(revoked, 1)
  assert.ok(pipe.writableEnded)
})
test('logout cancels late grants and timeout closes an idle pipe', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 })
  for (const logout of [true, false]) {
    const pipe = new PassThrough()
    let finish
    const seen = []
    pipe.on('data', (b) => seen.push(b))
    const stop = gamePipe(
      pipe,
      { ...lease, renewAt: Date.now() + 10, expiresAt: Date.now() + 20 },
      () =>
        new Promise((r) => {
          finish = r
        }),
      () => {}
    )
    t.mock.timers.tick(10)
    if (logout) stop()
    t.mock.timers.tick(10)
    finish(lease)
    await Promise.resolve()
    assert.ok(pipe.writableEnded)
    assert.equal(seen.length, 1)
  }
})
test('real child receives only game token through stdin', async () => {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "process.stdin.once('data',b=>{const d=JSON.parse(b);process.exit(d.type==='session'&&d.token.endsWith('native')&&!process.argv.includes(d.token)&&!Object.values(process.env).includes(d.token)?0:1)})"
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }
  )
  const stop = gamePipe(
    child.stdin,
    { ...lease, expiresAt: Date.now() + 60000, renewAt: Date.now() + 50000 },
    async () => lease,
    () => {}
  )
  const [result] = await once(child, 'close')
  stop()
  assert.equal(result, 0)
})
