export interface NavItem {
  key: string
  label: string
  current: boolean
  onSelect: () => void
}

/** The signed-in header links and signed-out help links. */
export function TopNav({ main, more }: { main: NavItem[]; more: NavItem[] }) {
  const links = (items: NavItem[], label: string) => (
    <nav className="topnav" aria-label={label}>
      {items.map((item) => (
        <button
          type="button"
          key={item.key}
          className="topnav-link"
          data-nav={item.key}
          aria-current={item.current ? 'page' : undefined}
          onClick={item.onSelect}
        >
          {item.label}
        </button>
      ))}
    </nav>
  )

  if (main.length === 0) return links(more, 'Help')
  return (
    <div className="site-nav" data-full="true">
      <div className="site-menu">
        {links(main, 'Main')}
      </div>
    </div>
  )
}
