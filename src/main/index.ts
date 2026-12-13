import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { autoUpdater } from 'electron-updater'
import icon from '../../resources/icon.png?asset'
import fs from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import axios from 'axios'
import extract from 'extract-zip'
import {
  studio,
  request,
  parseLaunch,
  exchange,
  gameIdOK,
  grant,
  gamePipe,
  signedURL,
  Denied
} from './session'

let main: BrowserWindow | null = null
let updating = false
let generation = 0
let attempt = 0
type Account = { session: string; gameId: string | null; name: string; subscribed: boolean }
let auth: Account | null = null
let stopPipe: (() => void) | undefined
let busy = false
const installing = new Map<string, AbortController>()
const send = (event: string, value: unknown) => {
  if (main && !main.isDestroyed()) main.webContents.send(event, value)
}
const state = () =>
  auth ? { name: auth.name, subscribed: auth.subscribed, gameId: auth.gameId, generation } : null
function clear() {
  ++generation
  stopPipe?.()
  stopPipe = undefined
  for (const controller of installing.values()) controller.abort()
  auth = null
}
function logout() {
  attempt++
  clear()
  send('account', null)
}
function message(text: string) {
  if (app.isReady()) dialog.showErrorBox('Livooth Studio', text)
}
async function openLink(raw: string) {
  const id = ++attempt
  try {
    const { code, gameId } = parseLaunch(raw)
    const session = await exchange(code)
    const profile = await request('login', session)
    if (id !== attempt) return
    if (!profile.success || profile.isSubscribed !== true || typeof profile.name !== 'string')
      throw new Denied()
    clear()
    auth = { session, gameId, name: profile.name, subscribed: true }
    send('account', state())
  } catch {
    if (id === attempt)
      message('Studio에서 다시 로그인하세요. 새 연결 코드는 60초 동안 유효합니다.')
  }
}

async function authorized(user: Account, endpoint: string, body?: object) {
  try {
    const result = await request(endpoint, user.session, body)
    if (auth !== user) throw new Denied()
    return result
  } catch (e) {
    if (e instanceof Denied && auth === user) logout()
    throw e
  }
}
async function checkAccount() {
  const user = auth
  if (!user) return
  try {
    const profile = await authorized(user, 'login')
    if (user === auth && profile.isSubscribed !== true) logout()
  } catch {
    /* A temporary outage is not a sign-out. */
  }
}
const folder = (id: string) => join(app.getPath('userData'), 'livooth-games-data', id)
function executable(root: string) {
  if (!fs.existsSync(root) || fs.lstatSync(root).isSymbolicLink()) return
  const entries: string[] = []
  function visit(dir: string, depth: number) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, item.name)
      if (item.isDirectory() && depth < 6 && !/^(engine|prereq|redist)$/i.test(item.name))
        visit(file, depth + 1)
      if (
        item.isFile() &&
        /\.exe$/i.test(item.name) &&
        !/^(crashreport|unins|setup|vc_redist)/i.test(item.name)
      )
        entries.push(file)
    }
  }
  visit(root, 0)
  // Use the actual game process for inherited stdin rather than a UE bootstrapper.
  return (
    entries.find((f) => /[\\/]Binaries[\\/]Win64[\\/].+-Win64-Shipping\.exe$/i.test(f)) ??
    entries.find((f) => dirname(f) === root) ??
    entries[0]
  )
}

async function catalog(user: Account, tab: 'library' | 'games') {
  const data = await authorized(user, tab)
  if (!data.success || !Array.isArray(data.games)) throw new Error()
  return data.games
    .filter((game) => gameIdOK(game.id))
    .map((game) => ({
      id: game.id,
      title: game.title,
      developer: game.developer,
      type: game.type,
      imageUrl: game.imageUrl,
      isOwned: game.isOwned,
      plays: game.plays,
      price: game.price,
      status:
        game.type === 'web' || (tab === 'library' && executable(folder(game.id)))
          ? 'installed'
          : 'uninstalled'
    }))
}
async function install(user: Account, id: string) {
  if (installing.has(id)) return false
  const controller = new AbortController()
  installing.set(id, controller)
  let stage = ''
  try {
    const { downloadUrl } = await authorized(user, 'download-url', { gameId: id })
    const url = signedURL(String(downloadUrl))
    const target = folder(id)
    fs.mkdirSync(dirname(target), { recursive: true })
    stage = fs.mkdtempSync(join(dirname(target), '.install-'))
    const archive = join(stage, 'game.zip'),
      destination = join(stage, 'game')
    const response = await axios.get(url, {
      responseType: 'stream',
      maxRedirects: 0,
      signal: controller.signal,
      timeout: 60000,
      onDownloadProgress: (e) => {
        if (e.total && user === auth)
          send('progress', { gameId: id, progress: Math.floor((100 * e.loaded) / e.total) })
      }
    })
    await pipeline(response.data, fs.createWriteStream(archive, { flags: 'wx' }))
    await extract(archive, {
      dir: destination,
      onEntry: (entry) => {
        if (
          ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
          entry.fileName.includes(':')
        )
          throw new Error()
      }
    })
    if (auth !== user || updating || !executable(destination)) return false
    if (fs.existsSync(target)) return !!executable(target)
    fs.renameSync(destination, target)
    return true
  } finally {
    installing.delete(id)
    if (stage) await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}
async function perform(id: string, action: string, channel: string) {
  const user = auth
  if (!user || updating || !gameIdOK(id) || !['play', 'install'].includes(action)) return false
  const game = (await catalog(user, 'library')).find((row) => row.id === id)
  if (!game || auth !== user || updating) return false
  if (game.type === 'web' && action === 'play') {
    await shell.openExternal(studio + '#games/play/' + encodeURIComponent(id))
    return true
  }
  if (game.type !== 'pc' || (user.gameId && user.gameId !== id)) return false
  if (action === 'install') return install(user, id)
  const exe = executable(folder(id))
  if (!exe || busy || stopPipe || typeof channel !== 'string') return false
  busy = true
  try {
    const renew = () => grant(user.session, id, channel)
    const lease = await renew()
    if (user !== auth || updating) return false
    const child = spawn(exe, [], {
      cwd: dirname(exe),
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: false
    })
    const spawned = await new Promise<boolean>((resolve) => {
      child.once('error', () => resolve(false))
      child.once('spawn', () => resolve(true))
    })
    if (!spawned || auth !== user || updating) {
      child.stdin.end()
      return false
    }
    const stop = gamePipe(child.stdin, lease, renew, () => {
      if (user === auth)
        message('게임의 방송 연결이 종료되었습니다. Studio에서 인증 후 게임을 다시 실행하세요.')
    })
    stopPipe = stop
    child.once('close', () => {
      stop()
      if (stopPipe === stop) stopPipe = undefined
    })
    return true
  } finally {
    busy = false
  }
}

function createWindow() {
  main = new BrowserWindow({
    width: 900,
    height: 670,
    backgroundColor: '#0b0c10',
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  main.webContents.on('will-navigate', (e) => e.preventDefault())
  main.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(studio)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  optimizer.watchWindowShortcuts(main)
  if (is.dev && process.env.ELECTRON_RENDERER_URL)
    void main.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void main.loadFile(join(__dirname, '../renderer/index.html'))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_, args) => {
    if (main?.isMinimized()) main.restore()
    main?.focus()
    const url = args.find((arg) => arg.startsWith('livooth://'))
    if (url) void openLink(url)
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    void openLink(url)
  })
  app.whenReady().then(() => {
    electronApp.setAppUserModelId('com.livooth.games.launcher')
    if (process.defaultApp && process.argv[1])
      app.setAsDefaultProtocolClient('livooth', process.execPath, [resolve(process.argv[1])])
    else app.setAsDefaultProtocolClient('livooth')
    function handle(channel: string, fn: (...args: any[]) => unknown) {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!main || event.senderFrame !== main.webContents.mainFrame) return null
        try {
          return await fn(...args)
        } catch {
          return null
        }
      })
    }
    handle('version', () => app.getVersion())
    handle('install-update', () => autoUpdater.quitAndInstall())
    handle('state', state)
    handle('logout', logout)
    handle('catalog', (tab) =>
      auth && ['games', 'library'].includes(tab) ? catalog(auth, tab) : null
    )
    handle('action', perform)
    autoUpdater.on('update-available', () => {
      updating = true
      send('update', 'Update Available! Downloading...')
    })
    autoUpdater.on('download-progress', (p) =>
      send('update', 'Downloading Update... ' + Math.round(p.percent) + '%')
    )
    autoUpdater.on('update-downloaded', () => {
      updating = true
      send('update', 'Update Ready!')
    })
    autoUpdater.on('error', () => {
      updating = false
      send('update', '')
    })
    createWindow()
    const url = process.argv.find((arg) => arg.startsWith('livooth://'))
    if (url) void openLink(url)
    setInterval(checkAccount, 60000).unref()
    if (app.isPackaged) void autoUpdater.checkForUpdatesAndNotify().catch(() => {})
  })
  app.on('before-quit', logout)
  app.on('window-all-closed', () => app.quit())
}
