import type { AppUpdater } from 'electron-updater'

// Keep the snapshot in the main process so startup events survive a late sign-in.
export function configureUpdates(
  updater: AppUpdater,
  inUse: () => boolean,
  publish: (message: string) => void
) {
  let status = ''
  let checking = false
  const ready = 'Update Ready!'
  const current = () => (status === ready && inUse() ? 'Update will install on exit' : status)
  const notify = () => publish(current())
  function set(next: string) {
    status = next
    notify()
  }
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = true
  updater.on('update-available', () => set('Downloading update…'))
  updater.on('download-progress', (p) => set('Downloading update… ' + Math.round(p.percent) + '%'))
  updater.on('update-downloaded', () => set(ready))
  updater.on('error', () => set(''))
  return {
    current,
    notify,
    async check() {
      if (checking || status || inUse()) return
      checking = true
      try {
        const result = await updater.checkForUpdates()
        await result?.downloadPromise
      } catch {
        set('')
      } finally {
        checking = false
      }
    },
    install() {
      if (status === ready && !inUse()) updater.quitAndInstall()
    }
  }
}
