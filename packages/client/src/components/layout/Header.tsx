import { useState } from 'react'
import { useNavigate, useLocation, Link } from 'react-router-dom'
import { useAuth } from '../../context/auth.js'
import { API_BASE_URL } from '../../lib/config.js'
import BuildLabel from './BuildLabel.js'

const ACTION = 'cursor-pointer no-underline hover:text-white'

export default function Header() {
  const { user, setUser } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const onSettings = location.pathname === '/settings'

  // Only the response clears the cookie, so without one we're still logged in.
  const [logoutFailed, setLogoutFailed] = useState(false)

  async function logout() {
    setLogoutFailed(false)
    try {
      const res = await fetch(`${API_BASE_URL}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      })
      if (!res.ok) throw new Error(`logout failed: ${res.status}`)
    } catch {
      setLogoutFailed(true)
      return
    }
    setUser(null)
    navigate('/login')
  }

  return (
    <header className="relative flex w-full shrink-0 items-center justify-between bg-[#00a676] px-4 md:px-[25px]">
      <h1
        role="button"
        tabIndex={0}
        aria-label="Go to chatter home"
        onClick={() => navigate('/')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            navigate('/')
          }
        }}
        className="m-0 cursor-pointer pt-[22px] pb-2 text-[40px] leading-[0.65] font-normal text-white md:pt-[35px] md:pb-[10px] md:text-[75px]"
      >
        chatter
      </h1>
      {user && (
        <div className="flex items-center gap-3 text-[20px] md:gap-6 md:text-[30px]">
          <Link to="/settings" className={`${ACTION} ${onSettings ? 'text-white' : 'text-black'}`}>
            settings
          </Link>
          <button className={`${ACTION} text-black`} onClick={logout}>
            {logoutFailed ? <span role="alert">retry log out</span> : 'log out'}
          </button>
        </div>
      )}
      <BuildLabel />
    </header>
  )
}
