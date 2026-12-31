import { useEffect, useRef, useState } from 'react'
import { socket } from '../lib/socket.js'

// What's typed but not sent, one per conversation. `new` is the message to a
// group that has no conversation yet.
export function useDrafts(key: string, onSend: SendMessage) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // Sends in flight, so Enter pressed twice doesn't send twice.
  const sending = useRef(new Set<string>())
  const draft = drafts[key] ?? ''
  // Conversations holding a message that was handed back.
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    function restore({ conversationId, body }: { conversationId: string; body: string }) {
      // Ahead of anything typed since, so that neither is lost.
      setDrafts((all) => ({
        ...all,
        [conversationId]: all[conversationId] ? `${body} ${all[conversationId]}` : body,
      }))
      setUnsent((ids) => new Set(ids).add(conversationId))
    }
    socket.on('message:unsent', restore)
    return () => socket.off('message:unsent', restore)
  }, [])

  async function send(body: string) {
    if (sending.current.has(key)) return
    sending.current.add(key)
    const typed = draft
    setUnsent((ids) => new Set([...ids].filter((id) => id !== key)))
    let target = key
    try {
      const sent = await onSend(body, (conversationId) => {
        // The group got its conversation: the draft belongs to that now.
        target = conversationId
        setDrafts(({ [key]: moved = '', ...rest }) => ({ ...rest, [conversationId]: moved }))
      })
      // Keep anything typed while this was sending.
      if (sent) setDrafts((all) => (all[target] === typed ? { ...all, [target]: '' } : all))
    } finally {
      sending.current.delete(key)
    }
  }

  return {
    draft,
    unsent: unsent.has(key),
    setDraft: (text: string) => setDrafts((all) => ({ ...all, [key]: text })),
    send,
  }
}

type SendMessage = (body: string, onConversation: (id: string) => void) => Promise<boolean>
