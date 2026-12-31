import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { socket } from '../lib/socket.js'
import { useAuth } from './auth.js'

interface SocketState {
  socketConnected: boolean
  setActiveConversationId: (id: string | null) => void
}

const SocketContext = createContext<SocketState>({
  socketConnected: false,
  setActiveConversationId: () => {},
})

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  // The id, not the user object: editing the profile must not reopen the socket.
  const userId = user?.id
  const [socketConnected, setSocketConnected] = useState(false)
  const activeConversationIdRef = useRef<string | null>(null)

  function setActiveConversationId(id: string | null) {
    activeConversationIdRef.current = id
    // Opening a conversation clears the alert. Hiding one mustn't.
    if (id !== null) document.title = 'chatter'
  }

  useEffect(() => {
    if (!userId) return

    socket.connect()
    function onConnect() {
      setSocketConnected(true)
    }
    function onDisconnect() {
      setSocketConnected(false)
    }
    function onMessageNew(message: { conversationId: string; senderId: string }) {
      // Not for your own message, sent from another device.
      if (message.senderId !== userId && message.conversationId !== activeConversationIdRef.current) {
        document.title = 'chatter!!!'
      }
    }

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('message:new', onMessageNew)

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('message:new', onMessageNew)
      socket.disconnect()
      setSocketConnected(false)
    }
  }, [userId])

  return (
    <SocketContext.Provider value={{ socketConnected, setActiveConversationId }}>{children}</SocketContext.Provider>
  )
}

export function useSocket() {
  return useContext(SocketContext)
}
