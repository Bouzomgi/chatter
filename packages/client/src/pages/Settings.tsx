import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/auth.js'
import { api } from '../lib/api.js'
import { getAvatarSrc } from '../lib/avatars.js'
import SubmissionArrow from '../components/SubmissionArrow.js'
import AvatarSelectionModal from '../components/modal/AvatarSelectionModal.js'
import type { User } from '@chatter/shared'

export default function Settings() {
  const { user, setUser } = useAuth()
  const navigate = useNavigate()

  const [selectedAvatarIndex, setSelectedAvatarIndex] = useState(user?.avatarIndex ?? 0)
  const [showModal, setShowModal] = useState(false)
  const [isShaking, setIsShaking] = useState(false)

  function shake() {
    setIsShaking(true)
    setTimeout(() => setIsShaking(false), 500)
  }

  async function submit() {
    try {
      const res = await api.put('/users/me', { avatarIndex: selectedAvatarIndex })
      const updated: User = await res.json()
      setUser(updated)
      navigate('/')
    } catch {
      shake()
    }
  }

  return (
    <div className="flex h-full w-full overflow-y-auto p-4">
      {showModal && (
        <AvatarSelectionModal
          onSelect={(index) => {
            setSelectedAvatarIndex(index)
            setShowModal(false)
          }}
          onClose={() => setShowModal(false)}
        />
      )}

      <div className="m-auto flex w-full max-w-[420px] flex-col justify-between gap-8 rounded-3xl bg-[#e0d0c180] px-6 py-4 lg:w-[30%] lg:max-w-none lg:min-w-[320px] lg:px-[3%] lg:py-[2%]">
        <h1 className="text-[50px] font-normal text-center m-0">settings</h1>

        <div className="flex flex-col items-center gap-3">
          <span className="text-[22px]">current avatar</span>
          {/* The outline is a filter on this wrapper, not the <img>: Safari
              clips an image's filter to the image's own box, which cut the
              outline off. The padding gives it room; the negative margin keeps
              the layout where it was. */}
          <button
            type="button"
            aria-label="change avatar"
            onClick={() => setShowModal(true)}
            className="-m-3 p-3 rounded-full border-none bg-transparent cursor-pointer transition-transform hover:scale-105 hover:drop-shadow-[4px_4px_0_rgba(0,166,118,0.65)] focus-visible:outline-2 focus-visible:outline-black"
          >
            <img
              src={getAvatarSrc(selectedAvatarIndex)}
              alt="current avatar"
              className="w-[120px] block"
              data-testid="current-avatar"
            />
          </button>
          <span className="text-[16px] text-gray-600">click to change</span>
        </div>

        <div className="flex justify-end items-center">
          <SubmissionArrow onSubmit={submit} isShaking={isShaking} />
        </div>
      </div>
    </div>
  )
}
