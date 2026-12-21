// Privileged process only. Never put a code or token in a renderer event.
import type { Writable } from 'node:stream'

export const api = 'https://livoothgames-production.up.railway.app'
export const gameIdOK = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[A-Za-z0-9_-]{1,200}$/.test(id) &&
  !/^(con|aux|prn|nul|com\d|lpt\d)$/i.test(id)
const valid = (s: unknown): s is string =>
  typeof s === 'string' && s.length < 4096 && /^lv1\.[\w-]+\.[\w-]+$/.test(s)

export function parseLaunch(input: string) {
  const u = new URL(input)
  const code = u.searchParams.get('code')
  const gameId = u.searchParams.get('gameId')
  if (
    u.protocol !== 'livooth:' ||
    !['auth', 'launch'].includes(u.host) ||
    u.username ||
    u.password ||
    u.hash ||
    (u.pathname && u.pathname !== '/') ||
    u.searchParams.getAll('code').length !== 1 ||
    [...u.searchParams.keys()].some((name) => name !== 'code' && name !== 'gameId') ||
    u.searchParams.getAll('gameId').length > 1 ||
    !valid(code) ||
    (u.host === 'launch' ? !gameIdOK(gameId) : gameId !== null)
  )
    throw new Error('Invalid launch')
  return { code, gameId }
}

export function signedURL(value: string) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !(
      url.hostname.endsWith('.r2.cloudflarestorage.com') ||
      ['auth.livoothgames.com', 'osxvjqlrzizwvuorjodg.supabase.co'].includes(url.hostname)
    )
  )
    throw new Error('Invalid download')
  return url.href
}

export class Denied extends Error {}

export async function request(endpoint: string, session?: string, body?: object) {
  // The deployed API names the session header X-API-Key. Only the issued lv1
  // launcher session is allowed there. Never accept a legacy key or a URL parameter.
  let payload: object | undefined
  if (endpoint === 'exchange') {
    const code = (body as { code?: unknown } | undefined)?.code
    if (session !== undefined || !valid(code)) throw new Denied()
    payload = { code }
  } else {
    if (!valid(session)) throw new Denied()
    if (endpoint === 'sdk-session' || endpoint === 'download-url') {
      const { gameId, tiktokId } = (body || {}) as { gameId?: unknown; tiktokId?: unknown }
      if (!gameIdOK(gameId)) throw new Denied()
      if (endpoint === 'sdk-session') {
        if (typeof tiktokId !== 'string' || !/^[a-z0-9_.]{1,64}$/.test(tiktokId)) throw new Denied()
        payload = { gameId, tiktokId }
      } else payload = { gameId }
    } else if (!['login', 'library', 'games'].includes(endpoint) || body !== undefined) {
      throw new Denied()
    }
  }
  const response = await fetch(api + '/launcher/' + endpoint, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
    credentials: 'omit',
    method: payload ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(session ? { 'X-API-Key': session } : {}) },
    body: payload ? JSON.stringify(payload) : undefined
  })
  if ([401, 403].includes(response.status)) throw new Denied()
  if (!response.ok) throw new Error('Service unavailable')
  return response.json() as Promise<Record<string, unknown>>
}

export async function exchange(code: string, send = request) {
  const { session, expiresIn } = await send('exchange', undefined, { code })
  if (!valid(session) || expiresIn !== 86400) throw new Denied()
  return session
}

export async function grant(session: string, gameId: string, channel: string, send = request) {
  const tiktokId = channel.trim().replace(/^@/, '').toLowerCase()
  if (!valid(session) || !gameIdOK(gameId) || !/^[a-z0-9_.]{1,64}$/.test(tiktokId))
    throw new Denied()
  const start = Date.now()
  const { token, expiresIn, refreshAfter } = await send('sdk-session', session, {
    gameId,
    tiktokId
  })
  if (!valid(token) || expiresIn !== 900 || refreshAfter !== 600) throw new Denied()
  // Bound local use to a conservative deadline, including transport time.
  return {
    type: 'session',
    gameId,
    tiktokId,
    token,
    expiresAt: start + expiresIn * 1000 - 2000,
    renewAt: start + refreshAfter * 1000
  }
}
type Lease = Awaited<ReturnType<typeof grant>>

export function gamePipe(
  pipe: Writable,
  initial: Lease,
  renew: () => Promise<Lease>,
  revoked: () => void
) {
  let closed = false
  let timer: ReturnType<typeof setTimeout>
  let expiry: ReturnType<typeof setTimeout>
  const stop = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    clearTimeout(expiry)
    if (!pipe.destroyed) pipe.end()
  }
  const fail = () => {
    if (!closed) {
      stop()
      revoked()
    }
  }
  pipe.on('error', fail)
  pipe.on('close', stop)
  async function refresh() {
    try {
      const next = await renew()
      if (!closed) write(next)
    } catch (error) {
      if (closed) return
      if (error instanceof Denied) fail()
      else timer = setTimeout(refresh, 15000)
    }
  }
  function write(lease: Lease) {
    if (
      lease.gameId !== initial.gameId ||
      lease.tiktokId !== initial.tiktokId ||
      lease.expiresAt <= Date.now() ||
      pipe.destroyed ||
      !pipe.writable
    )
      return fail()
    clearTimeout(expiry)
    const { renewAt, ...message } = lease
    expiry = setTimeout(fail, lease.expiresAt - Date.now())
    timer = setTimeout(refresh, Math.max(0, renewAt - Date.now()))
    if (!pipe.write(JSON.stringify(message) + '\n')) fail()
  }
  write(initial)
  return stop
}
