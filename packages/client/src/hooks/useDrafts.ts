import { useRef, useState } from 'react'

// What's typed but not sent, one per conversation. `new` is the message to a
// group that has no conversation yet.
export function useDrafts(key: string, onSend: SendMessage) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // Sends in flight, so Enter pressed twice doesn't send twice.
  const sending = useRef(new Set<string>())
  const draft = drafts[key] ?? ''

  async function send(body: string) {
    if (sending.current.has(key)) return
    sending.current.add(key)
    const typed = draft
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

  return { draft, setDraft: (text: string) => setDrafts((all) => ({ ...all, [key]: text })), send }
}

type SendMessage = (body: string, onConversation: (id: string) => void) => Promise<boolean>
