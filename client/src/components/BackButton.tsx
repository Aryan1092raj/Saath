import { BackIcon } from './Icons'

export function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="icon-btn back-button" aria-label={label} onClick={onClick}>
      <BackIcon />
    </button>
  )
}
