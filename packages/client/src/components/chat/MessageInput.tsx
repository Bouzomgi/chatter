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

  function send() {
    if (value.trim()) onSend(value.trim())
  }

  return (
    <div className="relative h-[63px] shrink-0 flex items-center justify-center gap-2 px-[4%] border-t border-gray-200">
      {disconnectedForAWhile && (
        <span role="status" className="absolute top-0 text-[11px] leading-4 text-gray-500">
          reconnecting…
        </span>
      )}
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // While an input method is composing, Enter picks a candidate. Safari
          // reports the Enter that ends composing only as key code 229.
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) send()
        }}
        enterKeyHint="send"
        maxLength={MAX_MESSAGE_LENGTH}
        data-testid="message-input"
        placeholder="message"
        aria-label="message"
        autoComplete="off"
        className="min-w-0 flex-1 h-11 border border-gray-300 rounded-[22px] text-[16px] indent-[14px] outline-none focus-visible:outline-2 focus-visible:outline-[#007a57]"
      />
      <button
        type="button"
        aria-label="Send"
        disabled={!value.trim()}
        // Keeps focus in the box, so a phone's keyboard stays up.
        onPointerDown={(e) => e.preventDefault()}
        onClick={send}
        className="h-11 w-11 shrink-0 rounded-full border-none bg-[#00a676] text-[22px] leading-none text-white cursor-pointer disabled:cursor-default disabled:opacity-40"
      >
        ↑
      </button>
    </div>
  )
}
