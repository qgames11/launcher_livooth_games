const origin = 'https://studio.livooth.com'
const home = origin + '/home'
export const studio = {
  landing: origin + '/',
  login: home + '#games/launcher-login',
  account: home + '#account',
  detail: (id: string) => home + '#games/detail/' + encodeURIComponent(id),
  play: (id: string) => home + '#games/play/' + encodeURIComponent(id)
}

export function isStudioLink(value: string) {
  try {
    const url = new URL(value)
    return (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      (url.pathname === '/' || url.pathname === '/home') &&
      !url.search
    )
  } catch {
    return false
  }
}
