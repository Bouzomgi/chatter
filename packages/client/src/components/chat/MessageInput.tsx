import { useEffect, useRef, useState } from 'react'

// The server rejects anything longer, with no reply.
const MAX_MESSAGE_LENGTH = 4000
// Long enough that a normal connect doesn't flash the notice.
const RECONNECTING_NOTICE_DELAY_MS = 1000

interface Props {
  // Resolves to false if the message wasn't sent.
  onSend: (body: string) => Promise<boolean>
  connected: boolean
}

export default function MessageInput({ onSend, connected }: Props) {
  const [text, setText] = useState('')
  const sendingRef = useRef(false)
  const [disconnectedForAWhile, setDisconnectedForAWhile] = useState(false)

  useEffect(() => {
    if (connected) return
    const timer = setTimeout(() => setDisconnectedForAWhile(true), RECONNECTING_NOTICE_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setDisconnectedForAWhile(false)
    }
  }, [connected])

  async function send() {
    const typed = text
    if (!typed.trim() || sendingRef.current) return
    sendingRef.current = true
    try {
      // Keep anything typed while this was sending.
      if (await onSend(typed.trim())) setText((current) => (current === typed ? '' : current))
    } finally {
      sendingRef.current = false
    }
  }

  return (
    <div className="relative h-[63px] shrink-0 flex items-center justify-center border-t border-gray-200">
      {disconnectedForAWhile && (
        <span role="status" className="absolute top-0 text-[11px] leading-4 text-gray-500">
          Reconnecting…
        </span>
      )}
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void send()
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
