import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/auth.js'
import FormField from '../components/FormField.js'
import SubmissionArrow from '../components/SubmissionArrow.js'
import { API_BASE_URL } from '../lib/config.js'

export default function Register() {
  const navigate = useNavigate()
  const { setUser } = useAuth()
  const [form, setForm] = useState({ email: '', username: '', password: '' })
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [isShaking, setIsShaking] = useState(false)

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    setForm((prev) => ({ ...prev, [e.target.id]: e.target.value }))
  }

  function shake() {
    setIsShaking(true)
    setTimeout(() => setIsShaking(false), 500)
  }

  async function submit() {
    setError('')
    setSuccess('')
    if (!form.email || !form.username || !form.password) {
      setError('all fields required')
      shake()
      return
    }
    try {
      const res = await fetch(`${API_BASE_URL}/auth/register`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      if (!res.ok) {
        const body = await res.json()
        setError(body.error ?? 'Could not register')
        shake()
        return
      }
      setUser(await res.json())
      navigate('/')
    } catch {
      setError('Could not connect to server')
      shake()
    }
  }

  return (
    <div className="flex h-full w-full overflow-y-auto p-4">
      <div className="m-auto flex w-full max-w-[420px] flex-col justify-between gap-4 rounded-3xl bg-[#e0d0c180] px-6 py-4 lg:w-[30%] lg:max-w-none lg:min-w-[320px] lg:px-[3%] lg:py-[2%]">
        <h1 className="text-[50px] font-normal text-center m-0">sign up</h1>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <FormField fieldName="email" autoComplete="email" value={form.email} onChange={handleChange} />
          <FormField fieldName="username" autoComplete="username" value={form.username} onChange={handleChange} />
          <FormField
            fieldName="password"
            autoComplete="new-password"
            value={form.password}
            onChange={handleChange}
            isPassword
          />
          <button type="submit" className="hidden" />
        </form>
        <div className="flex flex-col gap-2">
          <div role="alert" className="flex justify-center min-h-[32px] text-center text-[18px] text-balance">
            {success && <span className="text-green-700">{success}</span>}
            {error && <span className="text-red-900">{error}</span>}
          </div>
          <div className="flex justify-between items-center">
            <Link
              to="/login"
              className="text-[22px] hover:text-[#00a676] focus-visible:text-[#00a676] cursor-pointer no-underline text-inherit"
            >
              login?
            </Link>
            <SubmissionArrow onSubmit={submit} isShaking={isShaking} />
          </div>
        </div>
      </div>
    </div>
  )
}
