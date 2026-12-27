import { getAvatarSrc } from '../../lib/avatars.js'

type AvatarSelectionModalProps = {
  readonly onSelect: (index: number) => void
  readonly onClose: () => void
}

const AVATAR_COUNT = 9

export default function AvatarSelectionModal({ onSelect, onClose }: AvatarSelectionModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex overflow-y-auto p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
      onClick={onClose}
    >
      <div
        className="m-auto flex w-full max-w-[420px] flex-col gap-6 rounded-3xl bg-[#e0d0c1] p-5 sm:p-8"
        onClick={(e) => e.stopPropagation()}
        data-testid="avatar-selection-modal"
      >
        <div className="flex justify-between items-center">
          <span className="text-[24px]">choose an avatar</span>
          <button
            onClick={onClose}
            className="text-[32px] leading-none bg-transparent border-none cursor-pointer"
            aria-label="close"
          >
            <span className="inline-block transition-transform hover:scale-110">×</span>
          </button>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {Array.from({ length: AVATAR_COUNT }, (_, i) => (
            // Filter on the wrapper, with padding for the outline: see Settings.tsx.
            <div
              key={i}
              className="-m-3 p-3 cursor-pointer transition-transform hover:scale-105 hover:drop-shadow-[4px_4px_0_rgba(0,166,118,0.65)]"
            >
              <img
                src={getAvatarSrc(i)}
                alt={`avatar ${i + 1}`}
                className="w-full block"
                onClick={() => onSelect(i)}
                data-testid={`avatar-option-${i}`}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
