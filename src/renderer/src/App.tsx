import React, { useEffect, useState } from 'react'
import Login from './components/Login'
import MainLayout from './components/MainLayout'
export type Language = 'ko' | 'en' | 'id'
localStorage.removeItem('livooth-api-key')
localStorage.removeItem('livooth-user-name')
export default function App(): React.JSX.Element {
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
  if (!account) return <Login />
  return (
    <MainLayout
      key={account.generation}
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
