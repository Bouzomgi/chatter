import { useEffect, useRef, useState } from 'react'
import type { Message, UserSummary } from '@chatter/shared'
import { formatMessageTimestamp } from '../../lib/formatTimestamp.js'
import { getAvatarSrc } from '../../lib/avatars.js'

interface Props {
  messages: Message[]
  currentUserId: string
  participants?: UserSummary[]
  hasMore?: boolean
  onLoadMore?: () => void | Promise<void>
}

const TWO_HOURS_MS = 2 * 60 * 60 * 1000
const THIRTY_SECONDS_MS = 30 * 1000

function showTimestamp(prev: Message | undefined, curr: Message): boolean {
  if (!prev) return true
  const gap = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime()
  const prevDay = new Date(prev.createdAt)
  const currDay = new Date(curr.createdAt)
  const differentDays = prevDay.toDateString() !== currDay.toDateString()
  return gap >= TWO_HOURS_MS || differentDays
}

function addSpacing(prev: Message | undefined, curr: Message): boolean {
  if (!prev) return false
  const senderChanged = prev.senderId !== curr.senderId
  const gap = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime()
  return senderChanged || gap >= THIRTY_SECONDS_MS
}

export default function MessageThread({ messages, currentUserId, participants, hasMore, onLoadMore }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const firstMsgIdRef = useRef<string | undefined>(undefined)
  const prevScrollHeightRef = useRef<number | null>(null)
  const isLoadingMoreRef = useRef(false)
  // Noted as the reader scrolls: measured after a message is added, its own
  // height would count as having scrolled up.
  const atBottomRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  const lastMsgIdRef = useRef<string | undefined>(undefined)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)

  // Read out a message from someone else as it arrives. Only one appended to
  // what was already shown: not history, and not another conversation's.
  const [announcement, setAnnouncement] = useState('')
  const lastShownRef = useRef<Message | undefined>(undefined)

  useEffect(() => {
    const previous = lastShownRef.current
    const last = messages[messages.length - 1]
    lastShownRef.current = last
    if (!previous || !last || last.id === previous.id || last.senderId === currentUserId) return
    if (!messages.some((m) => m.id === previous.id)) return
    const sender = participants?.find((p) => p.id === last.senderId)?.username
    setAnnouncement(sender ? `${sender}: ${last.body}` : last.body)
  }, [messages, currentUserId, participants])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const firstId = messages[0]?.id
    const newest = messages[messages.length - 1]
    const appended = newest?.id !== lastMsgIdRef.current
    lastMsgIdRef.current = newest?.id

    // Older messages arrived: stay where the reader was. A live message
    // leaves the first one unchanged, and is handled below.
    if (prevScrollHeightRef.current !== null && firstId !== firstMsgIdRef.current) {
      el.scrollTop = el.scrollHeight - prevScrollHeightRef.current
      prevScrollHeightRef.current = null
      firstMsgIdRef.current = firstId
      return
    }

    if (firstId !== firstMsgIdRef.current) {
      firstMsgIdRef.current = firstId
      atBottomRef.current = true
      bottomRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior })
    } else if (appended && (atBottomRef.current || newest?.senderId === currentUserId)) {
      atBottomRef.current = true
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, currentUserId])

  async function loadOlder() {
    const el = containerRef.current
    if (!el || !onLoadMore || isLoadingMoreRef.current) return
    isLoadingMoreRef.current = true
    prevScrollHeightRef.current = el.scrollHeight
    setIsLoadingMore(true)
    setLoadMoreFailed(false)
    try {
      await onLoadMore()
    } catch {
      prevScrollHeightRef.current = null
      setLoadMoreFailed(true)
    } finally {
      isLoadingMoreRef.current = false
      setIsLoadingMore(false)
    }
  }

  function handleScroll() {
    const el = containerRef.current
    if (el) {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) atBottomRef.current = true
      // Only scrolling up leaves the bottom: a smooth scroll down passes through here.
      else if (el.scrollTop < lastScrollTopRef.current) atBottomRef.current = false
      lastScrollTopRef.current = el.scrollTop
    }
    // After a failure it takes the button, rather than every scroll asking again.
    if (el && hasMore && !loadMoreFailed && el.scrollTop < 100) void loadOlder()
  }

  return (
    <div
      ref={containerRef}
      data-testid="message-thread"
      className="flex-1 overflow-y-auto py-4"
      onScroll={handleScroll}
    >
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      <div className="w-[93%] mx-auto flex flex-col gap-1">
        {isLoadingMore && (
          <div data-testid="load-more-spinner" className="flex justify-center py-2">
            <div className="w-5 h-5 rounded-full border-2 border-gray-300 border-t-[#00a676] animate-spin" />
          </div>
        )}
        {loadMoreFailed && (
          <div role="alert" className="flex justify-center gap-2 py-2 text-[13px] text-red-900">
            <span>could not load older messages</span>
            <button type="button" onClick={loadOlder} className="cursor-pointer underline">
              retry
            </button>
          </div>
        )}
        {messages.map((msg, i) => {
          const prev = messages[i - 1]
          const isMine = msg.senderId === currentUserId
          const isGroup = participants !== undefined && participants.length > 1
          const showTs = showTimestamp(prev, msg)
          const addSpace = !showTs && addSpacing(prev, msg)
          const isNewRun = !prev || prev.senderId !== msg.senderId || showTs
          const showSenderInfo = isGroup && !isMine && isNewRun
          const sender = showSenderInfo ? participants?.find((p) => p.id === msg.senderId) : undefined

          return (
            <div key={msg.id}>
              {showTs && (
                <div className={`text-center text-[12px] text-gray-500 mb-2 ${i === 0 ? 'mt-1' : 'mt-2'}`}>
                  {formatMessageTimestamp(msg.createdAt)}
                </div>
              )}
              <div
                className={`flex ${isMine ? 'justify-end' : 'justify-start'} ${addSpace || showSenderInfo ? 'mt-2' : ''}`}
              >
                {isGroup && !isMine && (
                  <div className="w-8 shrink-0 mr-1 self-end">
                    {showSenderInfo && sender && (
                      <img
                        src={getAvatarSrc(sender.avatarIndex)}
                        alt={sender.username}
                        className="h-7 w-7 rounded-full"
                      />
                    )}
                  </div>
                )}
                <div className="flex flex-col items-start max-w-[60%]">
                  {showSenderInfo && sender && (
                    <span className="text-[11px] text-gray-500 mb-0.5 ml-1">{sender.username}</span>
                  )}
                  <div
                    className="px-3 py-2 rounded-[10px] text-[15px] leading-snug wrap-anywhere"
                    style={{
                      background: isMine ? 'rgba(0,166,118,0.2)' : 'rgba(217,217,217,0.7)',
                    }}
                  >
                    {msg.body}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
