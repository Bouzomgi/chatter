import { useEffect, useRef } from 'react'
import { getAvatarSrc } from '../../lib/avatars.js'

type AvatarSelectionModalProps = {
  readonly onSelect: (index: number) => void
  readonly onClose: () => void
}

const AVATAR_COUNT = 9

export default function AvatarSelectionModal({ onSelect, onClose }: AvatarSelectionModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)

  // Focus moves into the dialog, and back to where it was on closing.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    dialogRef.current?.querySelector<HTMLElement>('[data-testid="avatar-option-0"]')?.focus()
    return () => opener?.focus()
  }, [])

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') return onClose()
    if (e.key !== 'Tab') return
    // Tab wraps around inside the dialog.
    const buttons = dialogRef.current!.querySelectorAll<HTMLElement>('button')
    const [edge, wrapTo] = e.shiftKey
      ? [buttons[0], buttons[buttons.length - 1]]
      : [buttons[buttons.length - 1], buttons[0]]
    if (document.activeElement === edge) {
      e.preventDefault()
      wrapTo.focus()
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex overflow-y-auto p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-dialog-title"
        // So a click on the dialog's background doesn't drop focus, and Escape with it.
        tabIndex={-1}
        className="m-auto flex w-full max-w-[420px] flex-col gap-6 rounded-3xl bg-[#e0d0c1] p-5 sm:p-8"
        onClick={(e) => e.stopPropagation()}
        data-testid="avatar-selection-modal"
      >
        <div className="flex justify-between items-center">
          <span id="avatar-dialog-title" className="text-[24px]">
            choose an avatar
          </span>
          <button
            type="button"
            onClick={onClose}
            className="text-[32px] leading-none bg-transparent border-none cursor-pointer"
            aria-label="close"
          >
            <span className="inline-block transition-transform hover:scale-110">×</span>
          </button>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {Array.from({ length: AVATAR_COUNT }, (_, i) => (
            // Filter on a wrapper of the image, with padding for the outline: see Settings.tsx.
            <button
              key={i}
              type="button"
              onClick={() => onSelect(i)}
              data-testid={`avatar-option-${i}`}
              className="-m-3 p-3 rounded-full border-none bg-transparent cursor-pointer transition-transform hover:scale-105 hover:drop-shadow-[4px_4px_0_rgba(0,166,118,0.65)] focus-visible:outline-2 focus-visible:outline-black"
            >
              <img src={getAvatarSrc(i)} alt={`avatar ${i + 1}`} className="w-full block" />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
