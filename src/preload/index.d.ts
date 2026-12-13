export type AccountState = {
  name: string
  subscribed: boolean
  generation: number
  gameId: string | null
} | null
export type DownloadProgress = { gameId: string; progress: number }
declare global {
  interface Window {
    api: import('./index').LauncherAPI
  }
}
