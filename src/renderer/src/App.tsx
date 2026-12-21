import React, { useEffect, useState } from 'react'
import Login from './components/Login'
import MainLayout from './components/MainLayout'
export type Language = 'ko' | 'en' | 'id'
// Purge pre-1.0.20 credentials on upgrade without reading them into React.
for (const storage of [localStorage, sessionStorage]) {
  storage.removeItem('livooth-api-key')
  storage.removeItem('livooth-user-name')
}
export default function App(): React.JSX.Element {
  const [updateMsg, setUpdateMsg] = useState('')
  useEffect(() => {
    let changed = false
    const off = window.api.update((msg) => {
      changed = true
      setUpdateMsg(msg)
    })
    void window.api.updateStatus().then((initial) => {
      if (!changed) setUpdateMsg(initial)
    })
    return () => {
      changed = true
      off()
    }
  }, [])
  const [account, setAccount] = useState<Awaited<ReturnType<typeof window.api.state>>>(null)
  const [language, setLanguage] = useState<Language>(() => {
    const saved = localStorage.getItem('livooth-lang')
    return saved === 'id' || saved === 'en' ? saved : 'ko'
  })
  useEffect(() => {
    let changed = false
    const off = window.api.account((next) => {
      changed = true
      setAccount(next)
    })
    void window.api.state().then((initial) => {
      if (!changed) setAccount(initial)
    })
    return () => {
      changed = true
      off()
    }
  }, [])
  if (!account) return <Login updateMsg={updateMsg} />
  return (
    <MainLayout
      key={account.generation}
      updateMsg={updateMsg}
      requestedId={account.gameId}
      userName={account.name}
      isSubscribed={account.subscribed}
      onLogout={() => void window.api.logout()}
      language={language}
      onLangChange={(lang) => {
        setLanguage(lang)
        localStorage.setItem('livooth-lang', lang)
      }}
    />
  )
}
