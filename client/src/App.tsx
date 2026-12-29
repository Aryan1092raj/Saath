import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api, cleanRoomCode, type Id, type User } from './lib/api'
import {
  clearUser,
  hasSeenGuide,
  loadTheme,
  loadUser,
  markGuideSeen,
  saveTheme,
  saveUser,
} from './lib/storage'
import { applyTheme, type Theme } from './lib/theme'
import { Mark } from './components/Mark'
import { Backdrop } from './components/Decor'
import { GearIcon, MoonIcon, SunIcon } from './components/Icons'
import {
  CallRoom,
  Care,
  Chats,
  Contacts,
  DostLive,
  FamilyPage,
  FamilyTime,
  Faq,
  Guide,
  History,
  Letters,
  MemoryBook,
  NotFound,
  Notes,
  Privacy,
  RecordNote,
  Schedules,
  Settings,
  Summary,
  Terms,
  Tour,
  VoiceSetup,
  Wishes,
} from './screens/later'
import { Welcome } from './screens/Welcome'
import { Home } from './screens/Home'
import type { EndedInfo } from './screens/CallRoom'
import type { WriteTo } from './screens/Letters'
import type { WishPreset } from './screens/Wishes'
import { Notice } from './components/Notice'
import { accountApi } from './lib/accountApi'
import { clearSession, hasLegacySignIn, isSecondPhone, onSignedOut } from './lib/session'
import { isLangCode, type LangCode } from './lib/languages'
import './settings.css'
import type { NoteTarget } from './lib/familyApi'
import { SkeletonPage, type PageShape } from './components/Skeleton'
import { withViewTransition } from './hooks/viewTransition'
import './pages.css'
import { EasyHome } from './screens/EasyHome'
import { CallAlerts } from './components/CallAlerts'
import type { TourScreen } from './components/Tour'
import { Jugnu, jugnuOpen } from './components/Jugnu'
import { isLowEnd } from './three/support'
import { OutgoingRing } from './components/OutgoingRing'
import { EasyOffer } from './components/EasyOffer'
import { applyEasy, callAndRing, loadEasy, saveEasy, type Ring } from './lib/elderApi'
import './easy.css'
import { isKnownPath, pageFromLocation, pageInPath, screenFromPath, SCREEN_PATHS, type AddressedScreen, type Page } from './lib/routes'
import { track } from './lib/analytics'
import { setCanonical } from './lib/seo'
import { TopNav, type NavItem } from './components/TopNav'
import { PhoneNav, shouldShowPhoneNav } from './components/PhoneNav'
import { SectionTabs } from './components/FamilyTabs'
import { DostBuddy } from './components/Dost'
import { dostLiveApi } from './lib/dostLiveApi'
import { familyCode, type Chat } from './lib/chatApi'
import { contactTarget, isSavedId } from './lib/contactsApi'
import { StorageNotice } from './components/StorageNotice'
import { Assistant } from './components/Assistant'
import { OfflineBanner } from './components/OfflineBanner'
import { HowSarvam } from './screens/HowSarvam'

type Screen =
  | { name: 'welcome' }
  | { name: 'voice'; redo: boolean }
  /** The first-time walkthrough, between onboarding and the first call or Home. */
  | { name: 'guide' }
  | { name: 'home' }
  /** The family circle; `focusId` is someone picked on Home. */
  | { name: 'family'; focusId?: string }
  | { name: 'history' }
  | { name: 'chats'; open?: Chat }
  | { name: 'contacts' }
  /** `companion`: opened to talk to Dost, who speaks this language. */
  | { name: 'call'; code: string; companion?: LangCode }
  | { name: 'summary'; partnerName: string | null; code?: string; userId?: EndedInfo['userId'] }
  | { name: 'notes' }
  | { name: 'record-note'; to: NoteTarget; from: 'home' | 'family' | 'notes' }
  | { name: 'letters'; writeTo?: WriteTo; from?: 'contacts' }
  | { name: 'care' }
  | { name: 'wishes'; preset?: WishPreset }
  | { name: 'memory-book'; withId?: Id | null }
  | { name: 'settings' }
  | { name: 'schedules'; withId?: Id; from?: 'contacts' }
  | { name: 'family-time' }

type ScreenName = Screen['name']
const PAGE_SHAPES: Record<ScreenName | Page | 'not-found', PageShape> = {
  welcome: 'form', voice: 'form', guide: 'article', home: 'cards', family: 'list', history: 'list', chats: 'list',
  contacts: 'list', call: 'call', summary: 'article', notes: 'list', 'record-note': 'form', letters: 'list',
  care: 'list', wishes: 'cards', 'memory-book': 'cards', settings: 'form', schedules: 'form', 'family-time': 'cards',
  privacy: 'article', terms: 'article', faq: 'article', sarvam: 'article', 'not-found': 'article',
}
type SectionDestination = { label: string; screen: Screen }
type SectionGroup = { label: string; mainLabel: string; items: readonly SectionDestination[] }

const SECTION_GROUPS: readonly SectionGroup[] = [
  {
    label: 'Family',
    mainLabel: 'Family',
    items: [
      { label: 'People', screen: { name: 'family' } },
      { label: 'Contacts', screen: { name: 'contacts' } },
      { label: 'Chat', screen: { name: 'chats' } },
      { label: 'Care', screen: { name: 'care' } },
    ],
  },
  {
    label: 'Plan',
    mainLabel: 'Plan',
    items: [
      { label: 'Find a time', screen: { name: 'family-time' } },
      { label: 'Planned calls', screen: { name: 'schedules' } },
    ],
  },
  {
    label: 'Letters',
    mainLabel: 'Letters',
    items: [
      { label: 'Letters', screen: { name: 'letters' } },
      { label: 'Wishes', screen: { name: 'wishes' } },
      { label: 'Voice notes', screen: { name: 'notes' } },
    ],
  },
  {
    label: 'Memories',
    mainLabel: 'Memories',
    items: [
      { label: 'Past calls', screen: { name: 'history' } },
      { label: 'Memory book', screen: { name: 'memory-book' } },
    ],
  },
]

const sectionFor = (name: ScreenName) =>
  SECTION_GROUPS.find((group) => group.items.some((item) => item.screen.name === name || (name === 'record-note' && item.screen.name === 'notes')))

/** Pages (lib/routes.ts) open over any screen except a live call, from the URL hash or their own path. */
const pageFromHash = (): Page | null => pageFromLocation()

/** Tab titles: "Letters · Saath". The landing keeps the full title from index.html. */
const DEFAULT_TITLE = 'Saath · talk to family in their language'
/** The pages Dost waits at the foot of. */
const DOST_VIEWS = new Set<Screen['name']>([
  'home', 'family', 'contacts', 'history', 'summary', 'notes', 'letters', 'care', 'wishes', 'memory-book', 'schedules', 'family-time',
])

const TITLES: Record<Screen['name'] | Page | 'not-found', string> = {
  welcome: '',
  voice: 'Set up your voice',
  guide: 'How Saath works',
  home: 'Home',
  family: 'Family',
  contacts: 'Contacts',
  chats: 'Family chat',
  history: 'Past calls',
  call: 'Call',
  summary: 'After the call',
  notes: 'Voice notes',
  'record-note': 'Record a note',
  letters: 'Letters',
  care: 'Care',
  wishes: 'Wishes',
  'memory-book': 'Memory book',
  settings: 'Settings',
  schedules: 'Planned calls',
  'family-time': 'Find a time',
  faq: 'FAQ',
  privacy: 'Privacy policy',
  terms: 'Terms of use',
  'not-found': 'Page not found',
  sarvam: 'How Saath uses Sarvam',
}

function roomFromUrl(): string | null {
  const code = cleanRoomCode(new URLSearchParams(window.location.search).get('room') ?? '')
  return code.length === 6 ? code : null
}

function screenForAddress(name: AddressedScreen): Screen {
  return { name } as Screen
}

function addressScreen(s: Screen): Screen | null {
  if (!(s.name in SCREEN_PATHS)) return null
  if (s.name === 'family') return { name: 'family', ...(s.focusId ? { focusId: s.focusId } : {}) }
  if (s.name === 'chats') return { name: 'chats', ...(s.open ? { open: s.open } : {}) }
  if (s.name === 'letters') return { name: 'letters', ...(s.writeTo ? { writeTo: s.writeTo } : {}), ...(s.from ? { from: s.from } : {}) }
  if (s.name === 'wishes') return { name: 'wishes', ...(s.preset ? { preset: s.preset } : {}) }
  if (s.name === 'memory-book') return { name: 'memory-book', ...(s.withId ? { withId: s.withId } : {}) }
  if (s.name === 'schedules') return { name: 'schedules', ...(s.withId ? { withId: s.withId } : {}), ...(s.from ? { from: s.from } : {}) }
  return { name: s.name } as Screen
}

/** The code of a family link that was opened (`/?family=...`). */
function familyFromUrl(): string | null {
  return familyCode(new URLSearchParams(window.location.search).get('family') ?? '')
}

/** Whose contact link was opened (`/?contact=...`): their code, or the id of someone already saved. */
function contactFromUrl(): string | null {
  return contactTarget(new URLSearchParams(window.location.search).get('contact') ?? '')
}

function clearFromUrl(param: 'family' | 'contact') {
  const url = new URL(window.location.href)
  url.searchParams.delete(param)
  window.history.replaceState(window.history.state, '', url)
}

function setRoomInUrl(code: string | null) {
  const url = new URL(window.location.href)
  if (code) {
    url.pathname = '/'
    url.searchParams.set('room', code)
  }
  else url.searchParams.delete('room')
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url)
}

/** Leaves an unknown address for the app's root, keeping any ?room= and #page. */
function clearLostPath() {
  if (isKnownPath()) return
  const url = new URL(window.location.href)
  url.pathname = '/'
  window.history.replaceState(window.history.state, '', url)
}

const LEGACY_NOTE = 'Saath now keeps each sign-in safe with its own key. Please sign in again to carry on.'
const EXPIRED_NOTE = 'Please sign in again.'

const TOUR_VIEWS = new Set<string>(['home', 'family', 'history', 'family-time', 'settings'] satisfies TourScreen[])

export function App() {
  const [user, setUser] = useState<User | null>(() => loadUser())
  // Shown on Welcome: why this browser was signed out.
  const [signInNote, setSignInNote] = useState<string | null>(() => (hasLegacySignIn() ? LEGACY_NOTE : null))
  const [pendingRoom, setPendingRoom] = useState<string | null>(() => roomFromUrl())
  const [familyInvite, setFamilyInvite] = useState<string | null>(() => familyFromUrl())
  const [contact, setContact] = useState<string | null>(() => contactFromUrl())
  const [screen, setScreenNow] = useState<Screen>(() => {
    const u = loadUser()
    if (!u) return { name: 'welcome' }
    const room = roomFromUrl()
    if (room) return { name: 'call', code: room }
    const requested = screenFromPath(window.location.pathname)
    if (familyFromUrl()) return { name: 'family' }
    if (contactFromUrl()) return { name: 'contacts' }
    if (requested) return screenForAddress(requested)
    return { name: 'home' }
  })
  // The page is painted before React draws, so 3D scenes find the right colours.
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = loadTheme()
    applyTheme(saved)
    return saved
  })
  const changeTheme = (next: Theme) => {
    saveTheme(next)
    applyTheme(next)
    setTheme(next)
  }
  const [starters, setStarters] = useState<string[]>([])
  const [page, setPageNow] = useState<Page | null>(() => pageFromHash())
  // An address the app doesn't know shows "page not found" (a call link always wins).
  const [notFound, setNotFound] = useState(() => !isKnownPath())
  // Easy mode (grandparents): remembered per person on this device for the first paint, then checked with the server.
  const [easy, setEasyNow] = useState(() => loadEasy(loadUser()?.id))
  const [outgoing, setOutgoing] = useState<{ ring: Ring; name: string } | null>(null)
  const [incomingRing, setIncomingRing] = useState(false)
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [dostLive, setDostLive] = useState(false)
  const [dostCall, setDostCall] = useState(0)

  useEffect(() => {
    const textField = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true
      if (!(target instanceof HTMLInputElement)) return false
      return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(target.type)
    }

    let hasTextFocus = textField(document.activeElement)
    let focusTimer = 0
    const update = () => {
      const viewport = window.visualViewport
      setKeyboardOpen(hasTextFocus || !!viewport && window.innerHeight - viewport.height > 120)
    }
    const onFocusIn = (event: FocusEvent) => {
      hasTextFocus = textField(event.target)
      update()
    }
    const onFocusOut = () => {
      window.clearTimeout(focusTimer)
      focusTimer = window.setTimeout(() => {
        hasTextFocus = textField(document.activeElement)
        update()
      }, 0)
    }
    const viewport = window.visualViewport
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    window.addEventListener('resize', update)
    viewport?.addEventListener('resize', update)
    update()
    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('resize', update)
      viewport?.removeEventListener('resize', update)
    }
  }, [])
  // Finishing the guide starts the tour.
  const [tour, setTour] = useState(false)
  const screenScroll = useRef(0)
  const screenRef = useRef(screen)
  screenRef.current = screen
  const requestedAfterOnboarding = useRef<AddressedScreen | null>(screenFromPath(window.location.pathname))
  // Screen and page changes cross-fade with the View Transitions API where it exists.
  // Going anywhere in the app also leaves a "page not found" address.
  const setScreen = useCallback(
    (s: Screen, mode: 'push' | 'replace' = 'push') =>
      withViewTransition(() => {
        const requested = addressScreen(s)
        if (requested) {
          const path = SCREEN_PATHS[requested.name as AddressedScreen]
          const current = window.location.pathname.replace(/\/+$/, '') || '/'
          const state = window.history.state as { saathScreen?: Screen } | null
          if (current !== path) {
            const url = new URL(window.location.href)
            url.pathname = path
            url.hash = ''
            url.searchParams.delete('room')
            const nextState = { saathScreen: requested }
            if (mode === 'replace') window.history.replaceState(nextState, '', url)
            else window.history.pushState(nextState, '', url)
          } else {
            const nextState = { ...window.history.state, saathScreen: requested }
            const sameScreen = JSON.stringify(state?.saathScreen) === JSON.stringify(requested)
            if (mode === 'push' && !sameScreen) window.history.pushState(nextState, '', window.location.href)
            else window.history.replaceState(nextState, '', window.location.href)
          }
        } else if (mode === 'replace') {
          const url = new URL(window.location.href)
          url.pathname = '/'
          window.history.replaceState(null, '', url)
        } else {
          if (!isKnownPath()) clearLostPath()
          // Its own step in the history, so the browser's Back returns to the page it was opened from.
          if (s.name === 'record-note') window.history.pushState(null, '', window.location.href)
        }
        setNotFound(false)
        setScreenNow(s)
      }),
    [],
  )
  useEffect(() => {
    if (user && isKnownPath() && !pageInPath() && screen.name !== 'welcome' && screen.name !== 'voice' && screen.name !== 'guide' && addressScreen(screen)) {
      const current = window.location.pathname.replace(/\/+$/, '') || '/'
      const path = SCREEN_PATHS[screen.name as AddressedScreen]
      if (current !== path || !(window.history.state as { saathScreen?: unknown } | null)?.saathScreen) {
        const url = new URL(window.location.href)
        url.pathname = path
        window.history.replaceState({ saathScreen: addressScreen(screen) }, '', url)
      }
    }
  }, [])
  const setPage = useCallback((p: Page | null) => withViewTransition(() => setPageNow(p)), [])

  useEffect(() => setEasyNow(loadEasy(user?.id)), [user?.id])
  useEffect(() => applyEasy(easy && !!user, user?.language), [easy, user])
  const setEasy = useCallback(
    (on: boolean) => {
      if (user) saveEasy(user.id, on)
      setEasyNow(on)
    },
    [user],
  )
  const onRinging = useCallback((ring: Ring, name: string) => setOutgoing({ ring, name }), [])
  const endOutgoing = useCallback(() => setOutgoing(null), [])

  // A saved sign-in from before sessions has no token: forget it (the note above explains).
  useEffect(() => {
    if (hasLegacySignIn()) clearSession()
  }, [])

  // Any 401 (an expired or revoked token) brings the app back to Welcome.
  useEffect(
    () =>
      onSignedOut(() => {
        setUser(null)
        setTour(false)
        setSignInNote(EXPIRED_NOTE)
        requestedAfterOnboarding.current = null
        setScreen({ name: 'welcome' }, 'replace')
      }),
    [setScreen],
  )

  // Check the saved sign-in once and pick up changes made on another device.
  const checkedUser = useRef(false)
  useEffect(() => {
    if (!user || checkedUser.current) return
    checkedUser.current = true
    accountApi.me().then(
      (me) => {
        if (!me || String(me.id) !== String(user.id) || typeof me.name !== 'string' || !isLangCode(me.language)) return
        const serverEasy = (me as { easy_mode?: unknown }).easy_mode
        if (typeof serverEasy === 'boolean') {
          saveEasy(user.id, serverEasy)
          setEasyNow(serverEasy)
        }
        const fresh: User = { id: user.id, name: me.name, language: me.language, voice_id: me.voice_id ?? null }
        if (fresh.name !== user.name || fresh.language !== user.language || fresh.voice_id !== user.voice_id) {
          saveUser(fresh)
          setUser(fresh)
        }
      },
      () => undefined, // offline: keep going; a 401 is handled above
    )
  }, [user])

  useEffect(() => {
    if (screen.name === 'call') setRoomInUrl(screen.code)
    else if (screen.name !== 'welcome' && screen.name !== 'voice' && screen.name !== 'guide') setRoomInUrl(null)
    window.scrollTo({ top: 0 })
  }, [screen])

  useEffect(() => {
    if (!user || screen.name !== 'call') return
    let alive = true
    api.nextCall(user.id).then(
      (s) => alive && setStarters(s),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [user, screen.name])

  // Browser back and forward move between pages, since each page has its own hash.
  useEffect(() => {
    const sync = () => {
      if (screenRef.current.name === 'call') {
        const url = new URL(window.location.href)
        url.pathname = '/'
        url.searchParams.set('room', screenRef.current.code)
        window.history.pushState({ saathScreen: { name: 'call', code: screenRef.current.code } }, '', url)
        return
      }
      const saved = (window.history.state as { saathScreen?: Screen } | null)?.saathScreen
      const pathScreen = screenFromPath(window.location.pathname)
      const next = saved && addressScreen(saved) ? saved : pathScreen ? screenForAddress(pathScreen) : null
      const flow = ['welcome', 'voice', 'guide'].includes(screenRef.current.name)
      if (user && next && !flow) setScreenNow(next)
      setPageNow(pageFromHash())
      setNotFound(!isKnownPath())
    }
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
    }
  }, [user])

  // A page opened by a plain link (#faq) starts at its top too, not where the last screen was scrolled.
  useEffect(() => {
    if (page) window.scrollTo({ top: 0 })
  }, [page])

  const openPage = useCallback((p: Page) => {
    if (pageFromHash() === null) screenScroll.current = window.scrollY
    if (pageFromHash() !== p) {
      const url = new URL(window.location.href)
      url.hash = p
      // `from` marks a page opened from another page: closing it must not go back to that one.
      window.history.pushState({ saathPage: p, from: pageFromHash() }, '', url)
    }
    setPage(p)
    window.scrollTo({ top: 0 })
  }, [setPage])

  const closePage = useCallback(() => {
    const url = new URL(window.location.href)
    url.hash = ''
    if (pageInPath(url.pathname)) url.pathname = '/'
    window.history.replaceState(window.history.state, '', url)
    setPage(null)
    const y = screenScroll.current
    window.requestAnimationFrame?.(() => window.scrollTo({ top: y }))
  }, [setPage])

  const updateUser = useCallback((u: User) => {
    saveUser(u)
    setUser(u)
    setSignInNote(null)
  }, [])

  const tourTo = useCallback(
    (name: TourScreen) => jugnuOpen(`[data-nav="${name}"]`, () => setScreen({ name }), { onTap: 'finish' }),
    [setScreen],
  )
  const endTour = useCallback(() => {
    setTour(false)
    setScreen({ name: 'home' })
  }, [setScreen])

  const signedOut = useCallback(
    (note: string | null) => {
      clearUser()
      setUser(null)
      setTour(false)
      setSignInNote(note)
      requestedAfterOnboarding.current = null
      setScreen({ name: 'welcome' }, 'replace')
    },
    [setScreen],
  )

  const finishOnboarding = useCallback(() => {
    if (pendingRoom) {
      const code = pendingRoom
      setPendingRoom(null)
      setScreen({ name: 'call', code })
    } else if (familyInvite) setScreen({ name: 'family' })
    else if (contact) setScreen({ name: 'contacts' })
    else if (requestedAfterOnboarding.current) {
      const requested = requestedAfterOnboarding.current
      requestedAfterOnboarding.current = null
      setScreen(screenForAddress(requested), 'replace')
    }
    else setScreen({ name: 'home' }, 'replace')
  }, [pendingRoom, familyInvite, contact, setScreen])

  const contactUsed = useCallback(() => {
    setContact(null)
    clearFromUrl('contact')
  }, [])

  /** New people see the guide once, then go on to their call or Home. */
  const afterOnboarding = useCallback(() => {
    if (user && !pendingRoom && !hasSeenGuide(user.id)) setScreen({ name: 'guide' })
    else finishOnboarding()
  }, [user, pendingRoom, finishOnboarding, setScreen])

  // "Open the other phone": join as Nani in Hindi, with no form. If it fails, the form is still there.
  const joinedAsNani = useRef(false)
  useEffect(() => {
    if (user || !pendingRoom || !isSecondPhone() || joinedAsNani.current) return
    joinedAsNani.current = true
    const code = pendingRoom
    api.createUser('Nani', 'hi-IN').then(
      (u) => {
        updateUser({ ...u, voice_id: u.voice_id ?? null })
        setPendingRoom(null)
        setScreen({ name: 'call', code })
      },
      () => undefined,
    )
  }, [user, pendingRoom, updateUser, setScreen])

  const dark = theme.mode === 'dark'
  const toggleTheme = () => changeTheme({ ...theme, mode: dark ? 'light' : 'dark' })

  const leaveNotFound = useCallback(() => {
    clearLostPath()
    setNotFound(false)
  }, [])

  const onEnded = useCallback((info: EndedInfo) => {
    track('call_ended')
    setScreen({ name: 'summary', partnerName: info.partnerName, code: info.code, userId: info.userId })
  }, [setScreen])

  /** A call with Dost: hands-free where the server has it, or else a call room she is asked into. */
  const callDost = async () => {
    if (!user) return
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => null)
    const noMic = !!devices && !devices.some((d) => d.kind === 'audioinput')
    if (!noMic && (await dostLiveApi.enabled())) {
      setDostLive(true)
      return
    }
    const { code } = await api.createRoom(user.id)
    if (activePage) closePage()
    setScreen({ name: 'call', code, companion: user.language })
  }

  /** The landing's demo: a guest who speaks English calls Dost, who speaks Hindi, so the call is translated. */
  const startDemo = async () => {
    // Already saved when only opening the call failed last time.
    const guest = user ?? (await api.createUser('Guest', 'en-IN'))
    if (!user) updateUser({ ...guest, voice_id: guest.voice_id ?? null })
    const { code } = await api.createRoom(guest.id)
    setScreen({ name: 'call', code, companion: 'hi-IN' })
  }

  const startPair = async () => {
    const guest = user ?? (await api.createUser('Guest', 'en-IN'))
    if (!user) updateUser({ ...guest, voice_id: guest.voice_id ?? null })
    const { code } = await api.createRoom(guest.id)
    setScreen({ name: 'call', code })
  }

  const inCall = screen.name === 'call'
  // A live call always wins over a page, so a stale #faq can't hide it.
  const activePage = inCall ? null : page
  const screenKey = screen.name === 'call' ? `call-${screen.code}` : screen.name
  const lost = notFound && !inCall && !activePage
  const [lowEnd] = useState(() => isLowEnd())
  const view: Screen['name'] | Page | 'not-found' = activePage ?? (lost ? 'not-found' : screen.name)

  // Tab title, canonical address and an anonymous screen count for what is showing.
  useEffect(() => {
    const t = TITLES[view]
    document.title = t ? `${t} · Saath` : DEFAULT_TITLE
    if (activePage) setCanonical(`/${activePage}`)
    else if (!lost) setCanonical(addressScreen(screen) ? SCREEN_PATHS[screen.name as AddressedScreen] : '/')
    track(`view:${view}`)
    if (view === 'call') track('call_started')
  }, [view, activePage, lost, screenKey, screen])

  const skipToMain = (e: React.MouseEvent) => {
    e.preventDefault()
    document.getElementById('main')?.focus()
  }

  const link = (key: Screen['name'], label: string, to: Screen): NavItem => ({
    key,
    label,
    current: !activePage && screen.name === key,
    onSelect: () => {
      if (activePage) closePage()
      setScreen(to)
    },
  })
  const pageLink = (key: Page, label: string): NavItem => ({
    key,
    label,
    current: activePage === key,
    onSelect: () => (activePage === key ? closePage() : openPage(key)),
  })
  // Easy mode keeps the header down to the help links: its Home has everything else.
  const inApp = user !== null && !easy && screen.name !== 'welcome' && screen.name !== 'voice'
  const mainNav: NavItem[] = inApp
    ? [
        link('home', 'Home', { name: 'home' }),
        ...SECTION_GROUPS.map((group) => {
          const destination = group.items[0].screen
          return {
            ...link(destination.name, group.mainLabel, destination),
            current: !activePage && sectionFor(screen.name) === group,
          }
        }),
      ]
    : []
  const showPhoneNav = shouldShowPhoneNav({
    inApp,
    inCall,
    dostLive,
    easy,
    incomingRing,
    outgoingRing: outgoing !== null,
    keyboardOpen,
  })
  useEffect(() => {
    window.dispatchEvent(new Event('phone-nav-change'))
  }, [showPhoneNav])
  const settings = link('settings', 'Settings', { name: 'settings' })
  const moreNav: NavItem[] = [
    pageLink('guide', 'Guide'),
    pageLink('faq', 'FAQ'),
  ]
  const currentSection = !activePage ? sectionFor(screen.name) : undefined
  const sectionTabs = currentSection && screen.name !== 'record-note' && (
    <SectionTabs
      label={currentSection.label}
      items={currentSection.items.map((item) => ({
        key: item.screen.name,
        label: item.label,
        current: item.screen.name === screen.name,
        onSelect: () => setScreen(item.screen),
      }))}
      back={['notes', 'letters', 'care', 'wishes', 'memory-book', 'schedules', 'family-time'].includes(screen.name)
        ? {
            label: screen.name === 'notes' ? 'Home' : 'Back',
            onBack: () => {
              if (screen.name === 'letters') setScreen({ name: screen.from ?? 'home' })
              else if (screen.name === 'schedules') setScreen({ name: screen.from ?? 'home' })
              else setScreen({ name: 'home' })
            },
          }
        : undefined}
    />
  )

  return (
    <div className={`app${inCall ? ' app-call' : ''}${showPhoneNav ? ' app-with-phone-nav' : ''}`}>
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to content
      </a>
      {!easy && <Backdrop still={inCall || lowEnd} />}
      {!inCall && (
        <header className="topbar">
          <div className="topbar-inner">
            <button
              type="button"
              className="brand"
              onClick={() => {
                if (activePage) closePage()
                if (user) setScreen({ name: 'home' })
                else leaveNotFound()
              }}
              aria-label="Saath home"
            >
              <Mark size={44} />
              <span className="brand-text">
                <span>Saath</span>
                <small>
                  <span lang="hi">साथ</span> · together
                </small>
              </span>
            </button>
            <div className="topbar-end">
              <TopNav main={mainNav} more={moreNav} />
              {inApp && (
                <button
                  type="button"
                  className="icon-btn settings-btn"
                  data-nav="settings"
                  onClick={settings.onSelect}
                  aria-label={settings.label}
                  title={settings.label}
                  aria-current={settings.current ? 'page' : undefined}
                >
                  <GearIcon />
                </button>
              )}
              {!inApp && <button
                type="button"
                className="icon-btn"
                onClick={toggleTheme}
                aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {dark ? <SunIcon /> : <MoonIcon />}
              </button>}
            </div>
          </div>
        </header>
      )}

      <OfflineBanner />
      {!inCall && <StorageNotice onOpenPrivacy={() => openPage('privacy')} />}

      <main className={`shell shell-${lost ? 'not-found' : (activePage ?? screen.name)}`} id="main" tabIndex={-1}>
        {(inApp || easy && user !== null) && sectionTabs}
        <Suspense fallback={<SkeletonPage shape={PAGE_SHAPES[lost ? 'not-found' : activePage ?? screen.name]} />}>
          {lost && (
            <div className="screen" key="not-found">
              <NotFound path={window.location.pathname} onHome={leaveNotFound} onOpenFaq={() => openPage('faq')} />
            </div>
          )}
          {activePage === 'privacy' && (
            <div className="screen" key="page-privacy">
              <Privacy onClose={closePage} onOpenTerms={() => openPage('terms')} />
            </div>
          )}
          {activePage === 'terms' && (
            <div className="screen" key="page-terms">
              <Terms onClose={closePage} onOpenPrivacy={() => openPage('privacy')} />
            </div>
          )}
          {activePage === 'guide' && (
            <div className="screen" key="page-guide">
              <Guide
                firstTime={false}
                onDone={(how) => {
                  if (user) markGuideSeen(user.id)
                  setTour(how === 'finished')
                  closePage()
                }}
              />
            </div>
          )}
          {activePage === 'faq' && (
            <div className="screen" key="page-faq">
              <Faq onClose={closePage} onOpenGuide={() => openPage('guide')} />
            </div>
          )}
          {activePage === 'sarvam' && (
            <div className="screen" key="page-sarvam">
              <HowSarvam />
            </div>
          )}
          {/* The screen stays mounted under a page, so a half-filled form survives a look at the FAQ. */}
          <div className="screen" key={screenKey} hidden={activePage !== null || lost}>
            {screen.name === 'welcome' && signInNote && (
              <div className="signin-notice">
                <Notice kind="info" onClose={() => setSignInNote(null)}>
                  {signInNote}
                </Notice>
              </div>
            )}
            {screen.name === 'welcome' && contact && !isSavedId(contact) && (
              <div className="signin-notice">
                <Notice kind="info">Someone sent you their Saath link. Set up Saath first, then you can add them.</Notice>
              </div>
            )}
            {screen.name === 'welcome' && (
              <Welcome
                invited={pendingRoom}
                onDemo={startDemo}
                onPair={startPair}
                onDone={(u) => {
                  track('signed_up')
                  updateUser(u)
                  setScreen({ name: 'voice', redo: false })
                }}
              />
            )}

            {screen.name === 'voice' && user && !screen.redo && (
              <EasyOffer
                user={user}
                easy={easy}
                onEasyChange={(on) => {
                  setEasy(on)
                  // The voice step and the guide are in small English: go straight to the call or Easy Home.
                  if (on) finishOnboarding()
                }}
              />
            )}
            {screen.name === 'voice' && user && (
              <VoiceSetup
                user={user}
                redo={screen.redo}
                onDone={(voiceId) => {
                  track('voice_set_up')
                  updateUser({ ...user, voice_id: voiceId })
                  if (screen.redo) setScreen({ name: 'home' })
                  else afterOnboarding()
                }}
                onSkip={() => (screen.redo ? setScreen({ name: 'home' }) : afterOnboarding())}
              />
            )}

            {screen.name === 'guide' && user && (
              <Guide
                firstTime
                onDone={(how) => {
                  markGuideSeen(user.id)
                  setTour(how === 'finished')
                  finishOnboarding()
                }}
              />
            )}

            {(screen.name === 'home' || screen.name === 'contacts') && user && easy && (
              <EasyHome
                user={user}
                onEnterCall={(code) => setScreen({ name: 'call', code })}
                onRinging={onRinging}
                onOpenSettings={() => setScreen({ name: 'settings' })}
                link={contact}
                onLinkUsed={contactUsed}
              />
            )}

            {screen.name === 'schedules' && user && <Schedules user={user} initialWith={screen.withId} onBack={() => setScreen({ name: screen.from ?? 'home' })} />}
            {screen.name === 'family-time' && user && <FamilyTime user={user} onBack={() => setScreen({ name: 'home' })} onAddFamily={() => setScreen({ name: 'contacts' })} />}

            {screen.name === 'home' && user && !easy && (
              <Home
                user={user}
                onEnterCall={(code) => setScreen({ name: 'call', code })}
                onRedoVoice={() => setScreen({ name: 'voice', redo: true })}
                onOpenNotes={() => setScreen({ name: 'notes' })}
                onOpenChats={() => setScreen({ name: 'chats' })}
                onRecordNote={(to) => setScreen({ name: 'record-note', to, from: 'home' })}
                onOpenCare={() => setScreen({ name: 'care' })}
                onOpenFamily={(id) => setScreen({ name: 'family', focusId: id })}
                onOpenSchedules={() => setScreen({ name: 'schedules' })}
                onOpen={(name) => setScreen({ name })}
                onAddFamily={() => setScreen({ name: 'contacts' })}
                onRinging={onRinging}
                onSignOut={() => {
                  void accountApi.signOut().catch(() => undefined)
                  signedOut(null)
                }}
              />
            )}

            {screen.name === 'family' && user && (
              <FamilyPage
                user={user}
                focusId={screen.focusId}
                invite={familyInvite}
                onInviteUsed={() => {
                  setFamilyInvite(null)
                  clearFromUrl('family')
                }}
                onContactLink={(target) => {
                  setContact(target)
                  setScreen({ name: 'contacts' })
                }}
                onEnterCall={(code) => setScreen({ name: 'call', code })}
                onRinging={onRinging}
                onHome={() => setScreen({ name: 'home' })}
                onRecordNote={(to) => setScreen({ name: 'record-note', to, from: 'family' })}
                onOpenCare={() => setScreen({ name: 'care' })}
                onOpenWishes={(preset) => setScreen({ name: 'wishes', preset })}
                onOpenMemoryBook={() => setScreen({ name: 'memory-book' })}
              />
            )}

            {screen.name === 'contacts' && user && !easy && (
              <Contacts
                user={user}
                link={contact}
                onLinkUsed={contactUsed}
                onOpenChats={(open) => setScreen({ name: 'chats', open })}
                onEnterCall={(code) => setScreen({ name: 'call', code })}
                onRinging={onRinging}
                onLetter={(userId) => setScreen({ name: 'letters', writeTo: { userId }, from: 'contacts' })}
                onPlan={(withId) => setScreen({ name: 'schedules', withId, from: 'contacts' })}
              />
            )}

            {screen.name === 'chats' && user && (
              <Chats
                user={user}
                initial={screen.open}
                onOpenFamily={() => setScreen({ name: 'family' })}
              />
            )}

            {screen.name === 'history' && user && <History user={user} onHome={() => setScreen({ name: 'home' })} />}

            {screen.name === 'notes' && user && (
              <Notes
                user={user}
                onBack={() => setScreen({ name: 'home' })}
                onRecord={(to) => setScreen({ name: 'record-note', to, from: 'notes' })}
              />
            )}

            {screen.name === 'record-note' && user && (
              <RecordNote
                user={user}
                to={screen.to}
                onBack={() => setScreen({ name: screen.from })}
                onDone={() => setScreen({ name: 'notes' })}
              />
            )}

            {screen.name === 'letters' && user && (
              <Letters user={user} writeTo={screen.writeTo} onBack={() => setScreen({ name: screen.from ?? 'home' })} />
            )}

            {screen.name === 'care' && user && <Care user={user} onBack={() => setScreen({ name: 'home' })} />}

            {screen.name === 'wishes' && user && (
              <Wishes user={user} preset={screen.preset} onBack={() => setScreen({ name: 'home' })} onAddFamily={() => setScreen({ name: 'contacts' })} />
            )}

            {screen.name === 'memory-book' && user && (
              <MemoryBook user={user} initialWith={screen.withId ?? null} onBack={() => setScreen({ name: 'home' })} />
            )}

            {screen.name === 'settings' && user && (
              <Settings
                user={user}
                theme={theme}
                onThemeChange={changeTheme}
                onUserChange={updateUser}
                onRedoVoice={() => setScreen({ name: 'voice', redo: true })}
                onSignedOut={signedOut}
                onBack={() => setScreen({ name: 'home' })}
                easy={easy}
                onEasyChange={setEasy}
                onOpenSchedules={() => setScreen({ name: 'schedules' })}
                onOpenPage={openPage}
              />
            )}

            {screen.name === 'call' && user && (
              <CallRoom
                key={screen.code}
                user={user}
                code={screen.code}
                withCompanion={screen.companion}
                starters={starters}
                onEnded={onEnded}
                onLeave={() => setScreen({ name: 'home' })}
              />
            )}

            {screen.name === 'summary' && (
              <Summary
                partnerName={screen.partnerName}
                code={screen.code}
                userId={screen.userId}
                onHome={() => setScreen({ name: 'home' })}
                onStart={user?.name === 'Guest' ? () => signedOut(null) : undefined}
                onCallAgain={async (to) => {
                  if (!user) return setScreen({ name: 'home' })
                  // A fresh room. One person is rung; otherwise the call screen shows the invite link.
                  if (to) {
                    const { code, ring } = await callAndRing(user.id, to.id)
                    if (ring) onRinging(ring, to.name)
                    return setScreen({ name: 'call', code })
                  }
                  const { code } = await api.createRoom(user.id)
                  setScreen({ name: 'call', code })
                }}
                onPlanNext={user ? (withId) => setScreen({ name: 'schedules', withId }) : undefined}
                onOpenCare={user ? () => setScreen({ name: 'care' }) : undefined}
                onOpenLetters={
                  user ? () => setScreen({ name: 'letters', writeTo: { roomCode: screen.code ?? null } }) : undefined
                }
              />
            )}
          </div>
          {inApp && !lost && !activePage && DOST_VIEWS.has(screen.name) && <DostBuddy key={`dost-${screenKey}`} onCall={callDost} />}
        </Suspense>
      </main>
      {showPhoneNav && <PhoneNav items={mainNav} />}
      {user && (
        <CallAlerts
          user={user}
          active={!inCall && screen.name !== 'welcome' && screen.name !== 'voice'}
          onJoin={(code) => setScreen({ name: 'call', code })}
          onRinging={onRinging}
          onIncomingChange={setIncomingRing}
        />
      )}
      {inApp && !inCall && (
        <Assistant
          key={`assistant-${user.id}`}
          user={user}
          onOpenPage={(p) =>
            jugnuOpen(`[data-nav="${p}"]`, () => {
              if (p === 'guide' || p === 'faq') openPage(p)
              else {
                if (activePage) closePage()
                setScreen({ name: p })
              }
            })
          }
          onEnterCall={(code) => {
            if (activePage) closePage()
            setScreen({ name: 'call', code })
          }}
          onRinging={onRinging}
          onCallDost={callDost}
        />
      )}
      <Suspense fallback={null}>
        {dostLive && user && <DostLive key={dostCall} user={user} onClose={() => setDostLive(false)} onAgain={() => setDostCall((n) => n + 1)} />}
      </Suspense>
      {inApp && <Jugnu screen={activePage ?? screen.name} away={inCall || (screen.name === 'summary' && !activePage)} />}
      <Suspense fallback={null}>
        {tour && user && !easy && TOUR_VIEWS.has(view) && <Tour onGo={tourTo} onDone={endTour} />}
      </Suspense>
      {user && outgoing && (
        <OutgoingRing
          key={outgoing.ring.id}
          ring={outgoing.ring}
          name={outgoing.name}
          lang={user.language}
          onDone={endOutgoing}
        />
      )}
      {!inCall && (
        <footer className="footer mono">
          <span>Built with Sarvam AI</span>
          <nav className="footer-links" aria-label="About Saath">
            <button type="button" onClick={() => openPage('privacy')}>
              Privacy
            </button>
            <button type="button" onClick={() => openPage('terms')}>
              Terms
            </button>
            <button type="button" data-nav="guide" aria-current={activePage === 'guide' ? 'page' : undefined} onClick={() => openPage('guide')}>
              Guide
            </button>
            <button type="button" data-nav="faq" aria-current={activePage === 'faq' ? 'page' : undefined} onClick={() => openPage('faq')}>
              FAQ
            </button>
            <button type="button" onClick={() => openPage('sarvam')}>
              How Saath uses Sarvam
            </button>
          </nav>
        </footer>
      )}
    </div>
  )
}
