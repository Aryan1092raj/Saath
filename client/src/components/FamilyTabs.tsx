import { BackButton } from './BackButton'

export interface SectionTabItem {
  key: string
  label: string
  current: boolean
  onSelect: () => void
}

/** Navigation between screens in one section of the app. */
export function SectionTabs({ label, items, back }: { label: string; items: SectionTabItem[]; back?: { label: string; onBack: () => void } }) {
  return (
    <nav className="section-tabs" aria-label={label}>
      <div className="section-tabs-scroll">
        {items.map((item) => (
          <button
            type="button"
            key={item.key}
            className={`notes-tab${item.current ? ' active' : ''}`}
            data-nav={item.key}
            aria-current={item.current ? 'page' : undefined}
            onClick={item.current ? undefined : item.onSelect}
          >
            {item.label}
          </button>
        ))}
      </div>
      {back && <span className="section-tabs-back"><BackButton label={back.label} onClick={back.onBack} /></span>}
    </nav>
  )
}
