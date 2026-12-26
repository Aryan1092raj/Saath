import { useEffect, useRef, useState } from 'react'
import { CloseIcon, DownIcon, MenuIcon } from './Icons'

export interface NavItem {
  key: string
  label: string
  current: boolean
  onSelect: () => void
}

/** The header's links. `more` sits behind a More button; narrow screens fold everything behind a menu button. */
export function TopNav({ main, more }: { main: NavItem[]; more: NavItem[] }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)

  const closeMenu = () => {
    setOpen(false)
    // Only the button for this screen width is shown; focusing the hidden one does nothing.
    buttonRef.current?.focus()
    moreRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      closeMenu()
    }
    const onOutside = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('focusin', onOutside)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('focusin', onOutside)
    }
  }, [open])

  const links = (items: NavItem[], label: string) => (
    <nav className="topnav" aria-label={label}>
      {items.map((item) => (
        <button
          type="button"
          key={item.key}
          className="topnav-link"
          data-nav={item.key}
          aria-current={item.current ? 'page' : undefined}
          onClick={() => {
            if (open) closeMenu()
            item.onSelect()
          }}
        >
          {item.label}
        </button>
      ))}
    </nav>
  )

  if (main.length === 0) return links(more, 'Help')
  return (
    <div className="site-nav" ref={rootRef}>
      <button
        type="button"
        ref={buttonRef}
        className="icon-btn menu-btn"
        aria-expanded={open}
        aria-controls="site-menu"
        aria-label={open ? 'Close menu' : 'Open menu'}
        onClick={() => setOpen(!open)}
      >
        {open ? <CloseIcon /> : <MenuIcon />}
      </button>
      <div className="site-menu" id="site-menu" data-open={open}>
        {links(main, 'Main')}
        <button
          type="button"
          ref={moreRef}
          className="topnav-more"
          aria-expanded={open}
          aria-controls="more-menu"
          data-current={more.some((item) => item.current)}
          onClick={() => setOpen(!open)}
        >
          More <DownIcon width={14} height={14} />
        </button>
        <div className="more-menu" id="more-menu">
          {links(more, 'More')}
        </div>
      </div>
    </div>
  )
}
