import { CalendarIcon, HomeIcon, MemoryIcon, NoteIcon, PeopleIcon } from './Icons'
import type { NavItem } from './TopNav'

export function shouldShowPhoneNav(state: {
  inApp: boolean
  inCall: boolean
  dostLive: boolean
  easy: boolean
  incomingRing: boolean
  outgoingRing: boolean
  keyboardOpen: boolean
}): boolean {
  return state.inApp && !state.inCall && !state.dostLive && !state.easy && !state.incomingRing && !state.outgoingRing && !state.keyboardOpen
}

export function PhoneNav({ items }: { items: NavItem[] }) {
  return (
    <nav className="phone-nav" aria-label="Main" data-phone-nav>
      {items.map((item) => {
        const icon = item.key === 'home' ? <HomeIcon />
          : item.key === 'family' ? <PeopleIcon />
          : item.key === 'family-time' ? <CalendarIcon />
          : item.key === 'letters' ? <NoteIcon />
          : <MemoryIcon />
        return (
          <button
            type="button"
            key={item.key}
            className="phone-nav-link"
            data-nav={item.key}
            aria-current={item.current ? 'page' : undefined}
            onClick={item.onSelect}
          >
            {icon}
            <span>{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
