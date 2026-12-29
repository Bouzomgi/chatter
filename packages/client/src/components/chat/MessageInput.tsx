import { useEffect, useState } from 'react'

// The server rejects anything longer, with no reply.
const MAX_MESSAGE_LENGTH = 4000
// Long enough that a normal connect doesn't flash the notice.
const RECONNECTING_NOTICE_DELAY_MS = 1000

interface Props {
  value: string
  onChange: (text: string) => void
  onSend: (body: string) => void
  connected: boolean
}

export default function MessageInput({ value, onChange, onSend, connected }: Props) {
  const [disconnectedForAWhile, setDisconnectedForAWhile] = useState(false)

  useEffect(() => {
    if (connected) return
    const timer = setTimeout(() => setDisconnectedForAWhile(true), RECONNECTING_NOTICE_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setDisconnectedForAWhile(false)
    }
  }, [connected])

  return (
    <div className="relative h-[63px] shrink-0 flex items-center justify-center border-t border-gray-200">
      {disconnectedForAWhile && (
        <span role="status" className="absolute top-0 text-[11px] leading-4 text-gray-500">
          Reconnecting…
        </span>
      )}
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && value.trim()) onSend(value.trim())
        }}
        maxLength={MAX_MESSAGE_LENGTH}
        data-testid="message-input"
        placeholder="message"
        autoComplete="off"
        className="w-[90%] h-[30px] border border-gray-300 rounded-[15px] text-[14px] indent-[10px] outline-none"
      />
    </div>
  )
}
