export interface SectionTabItem {
  key: string
  label: string
  current: boolean
  onSelect: () => void
}

/** Navigation between screens in one section of the app. */
export function SectionTabs({ label, items }: { label: string; items: SectionTabItem[] }) {
  return (
    <nav className="section-tabs" aria-label={label}>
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
    </nav>
  )
}
