import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { ClipQueue, type QueuedClip } from '../audio/player'
import { MicError, Recorder, type Recording } from '../audio/recorder'
import { LiveController } from '../audio/streamSession'
import {
  api,
  ApiError,
  audioUrl,
  describeError,
  groupApi,
  normaliseGroup,
  type GroupRoom,
  type Id,
  type Reaction,
  type Turn,
  type User,
} from '../lib/api'
import { TONES, listNames, mergeOrder, toneFor, type Tone } from '../lib/group'
import { ParticipantStrip } from '../components/ParticipantStrip'
import { LANGUAGES, htmlLang, isLangCode, nativeName, type LangCode } from '../lib/languages'
import { useVideo } from '../hooks/useVideo'
import { VideoStage } from '../components/VideoStage'
import { useFamilyNames } from '../hooks/useFamilyNames'
import { RoomSocket, roomSocketUrl, type RoomEvent, type SocketStatus } from '../lib/ws'
import { liveSocketUrl, type LiveStatus } from '../lib/liveApi'
import { loadLivePref } from '../lib/storage'
import { Avatar } from '../components/Avatar'
import { Mark } from '../components/Mark'
import { HoldToTalk } from '../components/HoldToTalk'
import { VoiceOrb, type OrbMode } from '../components/VoiceOrb'
import { DOST } from '../components/Dost'
import { easyModeOn } from '../hooks/fxEnv'
import { easyT } from '../lib/easyI18n'
import { Notice } from '../components/Notice'
import { CallExtras, ReactionPops, SLOW_RATE, TypeBox, loadSlowPref, saveSlowPref, type Pop } from '../components/CallExtras'
import { CopyIcon, FlipIcon, PhoneOffIcon, PlayIcon, ShareIcon, SparkIcon, SpeakerIcon, VideoIcon, VideoOffIcon, WaveIcon } from '../components/Icons'
import { shareLink } from './Home'
import { useAwake } from '../hooks/useAwake'
import { PhotoIcon, ShareCard } from '../components/ShareCard'
import {
  SHARE_ACCEPT,
  ShareError,
  checkShareFile,
  loadRomanPref,
  prepareShareFile,
  rememberCall,
  saveRomanPref,
  shareApi,
  type RomanCaptions,
  type Share,
  type TurnWithLanguage,
} from '../lib/shareApi'
import '../share.css'
import '../live.css'
import '../group.css'
import '../call-extras.css'

const same = (a: Id | null | undefined, b: Id | null | undefined) => a != null && b != null && String(a) === String(b)

const PHONES_TIP_KEY = 'saath.liveHeadphonesTip'

function tipSeen(): boolean {
  try {
    return localStorage.getItem(PHONES_TIP_KEY) === '1'
  } catch {
    return true
  }
}

function markTipSeen(): void {
  try {
    localStorage.setItem(PHONES_TIP_KEY, '1')
  } catch {
    /* private mode */
  }
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map
  const next = { ...map }
  delete next[key]
  return next
}

function fmtMs(ms: number | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

/** What Sarvam did for this turn and how long each step took. A step that did not run is left out. */
function Timings({ t }: { t: Turn['timings_ms'] }) {
  if (!t) return null
  const parts = [
    ['heard', fmtMs(t.stt || undefined)],
    ['translated', fmtMs(t.translate || undefined)],
    ['spoken', fmtMs(t.tts || undefined)],
  ].filter(([, v]) => v) as [string, string][]
  if (parts.length === 0) return null
  return <span className="timings mono" title="How long each step took">{parts.map(([k, v]) => `${k} ${v}`).join(' · ')}</span>
}

/** Only the user fields, from a looser object (a socket event can carry other keys). */
function asUser(raw: Partial<User> & Record<string, unknown>): User | null {
  if (raw.id == null || typeof raw.name !== 'string') return null
  return {
    id: raw.id,
    name: raw.name,
    language: raw.language as User['language'],
    voice_id: typeof raw.voice_id === 'string' ? raw.voice_id : null,
  }
}

/** The users listed in a room state pushed over the socket. */
export function roomUsers(room: unknown): User[] {
  const list = (room as { users?: unknown } | null | undefined)?.users
  if (!Array.isArray(list)) return []
  return list.map((u) => (u && typeof u === 'object' ? asUser(u as Record<string, unknown>) : null)).filter((u): u is User => u !== null)
}

/** Who has the room open right now, when the server says (ids as strings). */
function onlineList(room: unknown): Set<string> | null {
  const list = (room as { online?: unknown } | null | undefined)?.online
  return Array.isArray(list) ? new Set(list.map((x) => String(x))) : null
}

export interface EndedInfo {
  partnerName: string | null
  /** Room and user, so the summary screen can load the memory and a spoken recap. */
  code?: string
  userId?: Id
}

type FeedItem = { kind: 'turn'; at: string; turn: Turn } | { kind: 'share'; at: string; share: Share }

/** Turns and shared photos in one timeline, oldest first (items without a time keep arrival order). */
export function mergeFeed(turns: Turn[], shares: Share[]): FeedItem[] {
  const items: FeedItem[] = [
    ...turns.map((turn) => ({ kind: 'turn' as const, at: (turn as TurnWithLanguage).created_at ?? '', turn })),
    ...shares.map((share) => ({ kind: 'share' as const, at: share.created_at ?? '', share })),
  ]
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => (a.item.at && b.item.at && a.item.at !== b.item.at ? (a.item.at < b.item.at ? -1 : 1) : a.i - b.i))
    .map(({ item }) => item)
}

/** What to play for a turn: its audio, or the phone's own voice when Sarvam made none. */
const clipOf = (t: Turn): QueuedClip => ({
  key: t.id,
  url: audioUrl(t.audio_url) || null,
  say: t.translation ? { text: t.translation, language: t.target_language } : undefined,
})

/** A recording that didn't go through, kept so it can be sent again without speaking again. */
interface UnsentRecording {
  blob: Blob
  key: string
}

/** Failures where the same recording may well work a moment later. */
const RESENDABLE = new Set(['network', 'upstream_error', 'rate_limited', 'unknown'])

export function CallRoom({
  user,
  code,
  withCompanion,
  starters,
  onEnded,
  onLeave,
}: {
  user: User
  code: string
  /** Opened to talk to Dost in this language, so it is asked in as soon as the sound is ready. */
  withCompanion?: LangCode
  starters: string[]
  onEnded: (info: EndedInfo) => void
  onLeave: () => void
}) {
  const recorder = useMemo(() => new Recorder(), [])
  const player = useMemo(() => new ClipQueue(), [])
  const [joined, setPeople] = useState<Record<string, User>>({})
  // Each person sees their own names for their family: "Papa", not "Rajesh".
  const names = useFamilyNames(user.id)
  const people = useMemo(
    () => Object.fromEntries(Object.entries(joined).map(([id, u]) => [id, names[id] ? { ...u, name: names[id] } : u])),
    [joined, names],
  )
  const [online, setOnline] = useState<Record<string, boolean>>({})
  const [turns, setTurns] = useState<Turn[]>([])
  const [processing, setProcessing] = useState<Record<string, boolean>>({})
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState<SocketStatus>('connecting')
  const [joinState, setJoinState] = useState<'joining' | 'ok' | 'failed' | 'full' | 'left'>('joining')
  useAwake(joinState === 'ok')
  // Group calls: everyone in join order, who still has a seat, and how many seats are free.
  const [order, setOrder] = useState<string[]>([String(user.id)])
  const [seated, setSeated] = useState<Record<string, boolean>>({})
  const [maxMembers, setMaxMembers] = useState(2)
  const [seatsLeft, setSeatsLeft] = useState(0)
  const [isHost, setIsHost] = useState(false)
  // Dost (AI) speaks another language than yours, so the call shows the translation.
  const [companionLanguage, setCompanionLanguage] = useState<LangCode>(user.language === 'ta-IN' ? 'hi-IN' : 'ta-IN')
  const [callingCompanion, setCallingCompanion] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [translatingId, setTranslatingId] = useState<Id | null>(null)
  const [unsent, setUnsent] = useState<UnsentRecording | null>(null)
  const [audioReady, setAudioReady] = useState(false)
  const [micOk, setMicOk] = useState(true)
  const [micWhy, setMicWhy] = useState('Your microphone is off.')
  const [error, setError] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [playingKey, setPlayingKey] = useState<string | number | null>(null)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [ending, setEnding] = useState(false)
  const [remoteEnded, setRemoteEnded] = useState(false)
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<number | undefined>(undefined)
  const [unlocking, setUnlocking] = useState(false)
  // Autoplay got blocked again mid-call: the next tap anywhere in the room unlocks it.
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [recording, setRecording] = useState(false)
  const [shares, setShares] = useState<Share[]>([])
  const [sharingMine, setSharingMine] = useState(false)
  // Who (other than you) is sharing a photo right now.
  const [sharingBy, setSharingBy] = useState<string | null>(null)
  const [readingId, setReadingId] = useState<Id | null>(null)
  const [roman, setRoman] = useState(loadRomanPref)
  const [captions, setCaptions] = useState<RomanCaptions>({})
  const captionsAsked = useRef(new Set<string>())
  const fileRef = useRef<HTMLInputElement>(null)
  const shareTimer = useRef<number | undefined>(undefined)
  const recordingRef = useRef(false)
  const micLevel = useRef(0)
  const feedRef = useRef<HTMLDivElement>(null)
  const processingTimers = useRef<Record<string, number>>({})
  const endedRef = useRef(false)
  const socketJoined = useRef(false)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  // The typed message last tried: sending the same words again after a failure keeps its key.
  const triedText = useRef<{ text: string; key: string } | null>(null)
  const [slow, setSlow] = useState(loadSlowPref)
  const [pops, setPops] = useState<Pop[]>([])
  const popTimers = useRef(new Set<number>())
  // Live mode: hands-free talking with streamed speech to text.
  const [liveOn, setLiveOn] = useState(false)
  const [liveStatus, setLiveStatus] = useState<LiveStatus>('off')
  const [liveMuted, setLiveMuted] = useState(false)
  /** What someone just said, in my language, while its voice is still being made. */
  const [early, setEarly] = useState<Record<string, string>>({})
  const [partials, setPartials] = useState<Record<string, string>>({})
  const [liveUsers, setLiveUsers] = useState<Record<string, boolean>>({})
  const [phonesTip, setPhonesTip] = useState(false)
  const [liveNote, setLiveNote] = useState<string | null>(null)
  const liveRef = useRef<LiveController | null>(null)
  const partialTimers = useRef<Record<string, number>>({})
  const playingRef = useRef<string | number | null>(null)

  // Everyone else with a seat, in join order. The first is "partner" for two-person wording.
  const others = useMemo(() => {
    const ids = mergeOrder(order, Object.keys(people))
    return ids
      .filter((id) => !same(id, user.id) && seated[id] !== false && people[id])
      .map((id) => people[id])
  }, [order, people, seated, user.id])
  const partner = others[0] ?? null
  const socketRef = useRef<RoomSocket | null>(null)
  const video = useVideo(socketRef, others, setHint)
  const isGroup = others.length > 1
  /** Easy mode: the few big words are in the person's own language. */
  const easyWords = easyModeOn() && user.language !== 'en-IN'
  const othersRef = useRef<User[]>([])
  othersRef.current = others
  const orderIds = useMemo(() => mergeOrder(order, Object.keys(people)), [order, people])
  const toneOf = useCallback((id: Id): Tone => toneFor(orderIds, user.id, id), [orderIds, user.id])
  const partnerNames = () => listNames(othersRef.current.map((o) => o.name)) || null

  /** Seats, order and names from a room state (REST or a socket event). */
  const applyGroup = useCallback((room: GroupRoom) => {
    if (room.members.length === 0) return
    setOrder((prev) => mergeOrder(room.members.map((m) => String(m.user.id)), prev))
    setSeated((prev) => {
      const next = { ...prev }
      for (const m of room.members) next[String(m.user.id)] = m.active
      return next
    })
    setPeople((prev) => {
      const next = { ...prev }
      for (const m of room.members) next[String(m.user.id)] = { ...next[String(m.user.id)], ...m.user }
      return next
    })
    setMaxMembers(room.maxMembers)
    setSeatsLeft(room.seatsLeft)
    setIsHost(room.members.some((m) => m.role === 'host' && same(m.user.id, user.id)))
  }, [user.id])
  const applyRoom = useCallback(
    (raw: unknown) => {
      if (raw && typeof raw === 'object') applyGroup(normaliseGroup(raw, code))
    },
    [applyGroup, code],
  )

  const addTurn = useCallback(
    (turn: Turn) => {
      setTurns((prev) => (prev.some((t) => same(t.id, turn.id)) ? prev : [...prev, turn]))
      const speaker = String(turn.speaker_id)
      setProcessing((p) => ({ ...p, [speaker]: false }))
      setPartials((p) => without(p, speaker))
      setEarly((p) => without(p, speaker))
      if (same(turn.speaker_id, user.id)) return
      if (turn.rendition_missing) {
        // I joined while it was being translated, or my language failed: ask for mine once.
        // If this fails too, the line keeps its "Translate for me" button.
        api
          .translateTurn(code, turn.id)
          .then((mine) => {
            setTurns((prev) => prev.map((t) => (same(t.id, mine.id) ? mine : t)))
            player.enqueue(clipOf(mine))
          })
          .catch(() => undefined)
      } else if (same(turn.listener_id, user.id)) {
        player.enqueue(clipOf(turn))
      }
    },
    [code, player, user.id],
  )

  const addShare = useCallback((share: Share) => {
    setShares((prev) => (prev.some((x) => same(x.id, share.id)) ? prev : [...prev, share]))
    if (!same(share.sharer_id, user.id)) {
      window.clearTimeout(shareTimer.current)
      setSharingBy(null)
    }
  }, [user.id])

  const loadShares = useCallback(() => {
    shareApi
      .list(code)
      .then((list) => setShares((prev) => [...list, ...prev.filter((p) => !list.some((x) => same(x.id, p.id)))]))
      .catch(() => {
        /* older server or offline: the feed still works without shares */
      })
  }, [code])

  const addPop = useCallback((userId: Id, reaction: Reaction) => {
    const key = crypto.randomUUID()
    setPops((prev) => [...prev, { key, userId, reaction }].slice(-2))
    const timer = window.setTimeout(() => {
      popTimers.current.delete(timer)
      setPops((prev) => prev.filter((p) => p.key !== key))
    }, 3500)
    popTimers.current.add(timer)
  }, [])

  /** The call is over for this tab: camera and live listening off. */
  const stopMedia = () => {
    video.stop()
    liveRef.current?.close()
    liveRef.current = null
    setLiveOn(false)
    setLiveStatus('off')
  }

  const handleEvent = useCallback(
    (e: RoomEvent) => {
      switch (e.type) {
        case 'joined': {
          // The server sends `{type, user_id, room}`: who connected, and the room with everyone in it.
          // Names and languages come from the room's users (or a `user` object, if a server sends one).
          const fromRoom = roomUsers(e.raw.room)
          const u = e.user
          const joinedId = u.id != null ? String(u.id) : null
          const joiner = joinedId && typeof u.name === 'string' ? asUser(u) : null
          setPeople((p) => {
            const next = { ...p }
            for (const ru of [...fromRoom, ...(joiner ? [joiner] : [])]) next[String(ru.id)] = { ...next[String(ru.id)], ...ru }
            return next
          })
          applyRoom(e.raw.room)
          const onlineIds = onlineList(e.raw.room)
          setOnline((o) => {
            const next = { ...o }
            if (onlineIds) for (const ru of fromRoom) next[String(ru.id)] = onlineIds.has(String(ru.id))
            if (joinedId) next[joinedId] = true
            return next
          })
          if (!same(joinedId, user.id)) {
            if (joinedId) video.arrived(Number(joinedId))
            return
          }
          // Our own socket came back: pick up what was said and shared while it was away.
          // Missed turns show in the feed without playing, since they may be minutes old.
          const room = normaliseGroup(e.raw.room, code)
          setTurns((prev) => [...prev, ...room.turns.filter((t) => !prev.some((p) => same(p.id, t.id)))])
          if (!socketJoined.current) {
            socketJoined.current = true
            return
          }
          others.forEach((o) => video.arrived(o.id))
          loadShares()
          if (room.ended && !endedRef.current) {
            endedRef.current = true
            setRemoteEnded(true)
          }
          return
        }
        case 'left':
          if (e.userId != null) setOnline((o) => ({ ...o, [String(e.userId)]: false }))
          return
        case 'members':
          // Someone took or gave up a seat in a group call.
          applyRoom(e.raw.room)
          if (e.action === 'left' && e.userId != null) {
            const id = String(e.userId)
            video.gone(e.userId)
            setOnline((o) => ({ ...o, [id]: false }))
            setProcessing((p) => ({ ...p, [id]: false }))
            setPartials((p) => without(p, id))
            setEarly((p) => without(p, id))
          }
          return
        case 'rendition_error': {
          if (same(e.speakerId, user.id)) {
            const who = listNames(e.listenerIds.map((id) => people[String(id)]?.name ?? 'Family'))
            setHint(`${who} couldn't get that in ${nativeName(e.language)}. Try saying it again.`)
          } else if (e.listenerIds.some((id) => same(id, user.id))) {
            setHint("That message couldn't be translated into your language. Ask them to say it again.")
          }
          return
        }
        case 'processing': {
          if (e.userId == null) return
          const id = String(e.userId)
          setProcessing((p) => ({ ...p, [id]: true }))
          window.clearTimeout(processingTimers.current[id])
          // Safety net in case the turn never arrives.
          processingTimers.current[id] = window.setTimeout(
            () => setProcessing((p) => ({ ...p, [id]: false })),
            45_000,
          )
          return
        }
        case 'turn':
          addTurn(e.turn)
          return
        case 'rtc':
          video.handle(e.userId, e.data)
          return
        case 'reaction':
          addPop(e.userId, e.reaction)
          return
        case 'share':
          addShare(e.share)
          return
        case 'share_processing':
          if (e.userId == null || same(e.userId, user.id)) return
          setSharingBy(String(e.userId))
          window.clearTimeout(shareTimer.current)
          // Safety net in case the share never arrives.
          shareTimer.current = window.setTimeout(() => setSharingBy(null), 120_000)
          return
        case 'share_error':
          if (e.userId == null || same(e.userId, user.id)) return
          window.clearTimeout(shareTimer.current)
          setSharingBy(null)
          return
        case 'live_partial': {
          if (e.userId == null) return
          const id = String(e.userId)
          if (e.language) {
            window.clearTimeout(partialTimers.current[`early-${id}`])
            setEarly((p) => ({ ...p, [id]: e.text }))
            partialTimers.current[`early-${id}`] = window.setTimeout(() => setEarly((p) => without(p, id)), 20_000)
            return
          }
          window.clearTimeout(partialTimers.current[id])
          if (!e.text) {
            setPartials((p) => without(p, id))
            return
          }
          setPartials((p) => ({ ...p, [id]: e.text }))
          // A caption that stops updating is stale; the turn replaces a final one.
          partialTimers.current[id] = window.setTimeout(() => setPartials((p) => without(p, id)), e.final ? 8000 : 5000)
          return
        }
        case 'live_state': {
          if (e.userId == null) return
          const id = String(e.userId)
          setLiveUsers((u) => ({ ...u, [id]: e.on }))
          if (!e.on) setPartials((p) => without(p, id))
          return
        }
        case 'live_error': {
          if (e.userId == null) return
          const id = String(e.userId)
          setProcessing((p) => ({ ...p, [id]: false }))
          setPartials((p) => without(p, id))
          setEarly((p) => without(p, id))
          return
        }
        case 'ended': {
          if (endedRef.current) return
          endedRef.current = true
          stopMedia()
          onEnded({ partnerName: partnerNames(), code, userId: user.id })
          return
        }
      }
    },
    // partnerNames reads a ref; people is read for names in a failure hint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addTurn, addShare, addPop, applyRoom, code, loadShares, onEnded, others, people, user.id, video],
  )

  const handlerRef = useRef(handleEvent)
  handlerRef.current = handleEvent

  // Join over REST, then listen on the socket.
  useEffect(() => {
    let alive = true
    let socket: RoomSocket | null = null
    setPeople({ [String(user.id)]: user })
    rememberCall(code, user.id)
    groupApi
      .join(code, user.id)
      .then((room) => {
        if (!alive) return
        setJoinState('ok')
        applyGroup(room)
        const map: Record<string, User> = { [String(user.id)]: user }
        const on: Record<string, boolean> = {}
        const here = room.online ? new Set(room.online) : null
        for (const u of room.users) {
          map[String(u.id)] = u
          on[String(u.id)] = here ? here.has(String(u.id)) || same(u.id, user.id) : true
        }
        setPeople((prev) => ({ ...prev, ...map }))
        setOnline(on)
        setTurns(room.turns)
        loadShares()
        if (room.ended) {
          endedRef.current = true
          setRemoteEnded(true)
          return
        }
        socket = new RoomSocket(
          roomSocketUrl(code, user.id),
          (e) => handlerRef.current(e),
          (s) => {
            if (!alive) return
            setStatus(s)
            if (s === 'left') {
              endedRef.current = true
              stopMedia()
              recorder.close()
              setJoinState('left')
            }
          },
        )
        socketRef.current = socket
        socket.connect()
      })
      .catch((err) => {
        if (!alive) return
        if (err instanceof ApiError && err.code === 'room_full') {
          setJoinState('full')
          return
        }
        setJoinState('failed')
        setError(describeError(err))
      })
    return () => {
      alive = false
      socket?.close()
    }
    // Only a new room or user should reconnect; the latest handler is read through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, user.id, loadShares])

  // No live connection: ask for new turns, so nobody waits for a reload.
  const turnsRef = useRef(turns)
  turnsRef.current = turns
  const upToDateAt = useRef(Date.now())
  useEffect(() => {
    if (joinState !== 'ok' || remoteEnded) return
    if (status === 'open')
      return () => {
        upToDateAt.current = Date.now()
      }
    let alive = true
    let askedAt = 0
    const timer = window.setInterval(() => {
      // One request at a time, unless it has hung.
      if (Date.now() - askedAt < 15_000 || endedRef.current) return
      const mine = (askedAt = Date.now())
      groupApi
        .get(code)
        .then((room) => {
          if (!alive || endedRef.current || mine !== askedAt) return
          applyGroup(room)
          // No renditions yet: the server is still saving that turn, so the next answer has all of it.
          const fresh = room.turns.filter((n) => n.renditions?.length !== 0 && !turnsRef.current.some((t) => same(t.id, n.id)))
          // After a longer gap, missed turns show without playing, as they do when the connection comes back.
          if (Date.now() - upToDateAt.current < 15_000) fresh.forEach(addTurn)
          else setTurns((prev) => [...prev, ...fresh.filter((n) => !prev.some((t) => same(t.id, n.id)))])
          upToDateAt.current = Date.now()
          if (room.ended) handlerRef.current({ type: 'ended', raw: {} })
        })
        .catch(() => undefined)
        .finally(() => {
          if (mine === askedAt) askedAt = 0
        })
    }, 3000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [addTurn, applyGroup, code, joinState, remoteEnded, status])

  useEffect(() => {
    player.onChange = (key) => {
      playingRef.current = key
      setPlayingKey(key)
      // Echo guard: mute the live mic while a reply plays on this device.
      liveRef.current?.setPlaying(key !== null)
    }
    player.onError = () => setHint("One reply couldn't be played. Tap its play button to try again.")
    player.onBlocked = () => setAudioBlocked(true)
    const timers = processingTimers.current
    const captionTimers = partialTimers.current
    const popped = popTimers.current
    return () => {
      popped.forEach((t) => window.clearTimeout(t))
      liveRef.current?.close()
      liveRef.current = null
      player.stop()
      recorder.close()
      Object.values(timers).forEach((t) => window.clearTimeout(t))
      Object.values(captionTimers).forEach((t) => window.clearTimeout(t))
      window.clearTimeout(shareTimer.current)
      window.clearTimeout(copiedTimer.current)
    }
  }, [player, recorder])

  useEffect(() => player.setRate(slow ? SLOW_RATE : 1), [player, slow])

  // Keep the newest turn in view.
  useEffect(() => {
    const el = feedRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns.length, shares.length, processing, sending, sharingMine, sharingBy, early, error, audioReady, micOk, audioBlocked])

  // Roman-script captions: fetch once per turn while the toggle is on.
  useEffect(() => {
    if (!roman) return
    const missing = turns.filter((t) => !captionsAsked.current.has(String(t.id))).map((t) => t.id)
    if (missing.length === 0) return
    missing.forEach((id) => captionsAsked.current.add(String(id)))
    let alive = true
    shareApi
      .roman(code, user.id, missing)
      .then((c) => alive && setCaptions((prev) => ({ ...prev, ...c })))
      .catch((err) => {
        missing.forEach((id) => captionsAsked.current.delete(String(id)))
        if (alive) setHint(err instanceof ShareError ? err.message : 'Roman captions are not available right now.')
      })
    return () => {
      alive = false
    }
  }, [roman, turns, code, user.id])

  const toggleRoman = () => {
    setRoman((on) => {
      saveRomanPref(!on)
      return !on
    })
  }

  const pickFile = () => fileRef.current?.click()

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const problem = checkShareFile(file)
    if (problem) {
      setError(problem)
      return
    }
    setSharingMine(true)
    setError(null)
    try {
      const blob = await prepareShareFile(file)
      addShare(await shareApi.share(code, user.id, blob))
    } catch (err) {
      setError(err instanceof ShareError ? err.message : describeError(err))
    } finally {
      setSharingMine(false)
    }
  }

  const readShare = async (share: Share) => {
    const key = `share-${share.id}`
    if (share.audio_url) {
      player.playNow({ key, url: share.audio_url })
      return
    }
    setReadingId(share.id)
    try {
      const { audio_url } = await shareApi.speak(share.id, user.id)
      setShares((prev) => prev.map((x) => (same(x.id, share.id) ? { ...x, audio_url } : x)))
      await player.unlock()
      player.playNow({ key, url: audio_url })
    } catch (err) {
      setError(err instanceof ShareError ? err.message : describeError(err))
    } finally {
      setReadingId(null)
    }
  }

  useEffect(() => {
    if (!confirmEnd) return
    const t = window.setTimeout(() => setConfirmEnd(false), 3500)
    return () => window.clearTimeout(t)
  }, [confirmEnd])

  const unlockAgain = useCallback(() => {
    if (player.isUnlocked) return
    void player.unlock().then((ok) => ok && setAudioBlocked(false))
  }, [player])

  useEffect(() => {
    recorder.onLost = () => {
      setMicOk(false)
      setMicWhy('Your microphone is off.')
    }
    return () => {
      recorder.onLost = null
    }
  }, [recorder])

  const unlockingRef = useRef(false)
  const joinAudio = async () => {
    // a ref, not state: a quick double tap lands before React re-renders
    if (unlockingRef.current) return
    unlockingRef.current = true
    setUnlocking(true)
    try {
      if (!(await player.unlock())) setAudioBlocked(true)
      await recorder.open()
      setMicOk(true)
    } catch (err) {
      setMicOk(false)
      setMicWhy(err instanceof MicError ? err.message : describeError(err))
    } finally {
      unlockingRef.current = false
      setUnlocking(false)
      setAudioReady(true)
    }
  }

  const showSent = (turn: Turn) => {
    addTurn(turn)
    if (turn.failed?.length) {
      const missed = turn.failed.flatMap((f) => f.listener_ids.map((id) => people[String(id)]?.name ?? 'Family'))
      setHint(`${listNames(missed)} didn't get that one. Try saying it again.`)
    }
  }

  const sendRecording = async (rec: UnsentRecording) => {
    setHint(null)
    setError(null)
    setUnsent(null)
    setSending(true)
    try {
      showSent(await api.sendTurn(code, user.id, rec.blob, rec.key))
    } catch (err) {
      setError(describeError(err))
      if (err instanceof ApiError && RESENDABLE.has(err.code)) setUnsent(rec)
    } finally {
      setSending(false)
    }
  }

  /** The words stay in the box until they are through, so Send is also "try again". */
  const sendText = async () => {
    const text = draft.trim()
    if (!text || sending) return
    if (triedText.current?.text !== text) triedText.current = { text, key: crypto.randomUUID() }
    setHint(null)
    setError(null)
    setUnsent(null)
    setSending(true)
    try {
      showSent(await api.sendText(code, user.id, text, triedText.current.key))
      triedText.current = null
      setDraft('')
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSending(false)
    }
  }

  const react = (reaction: Reaction) => {
    // Shown when the server sends it back, so what you see is what they see.
    api.react(code, reaction).catch((err) => setError(describeError(err)))
  }

  const toggleSlow = () => {
    saveSlowPref(!slow)
    setSlow(!slow)
  }

  const translateForMe = async (id: Id) => {
    setTranslatingId(id)
    try {
      const turn = await api.translateTurn(code, id)
      setTurns((prev) => prev.map((t) => (same(t.id, id) ? turn : t)))
      player.enqueue(clipOf(turn))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setTranslatingId(null)
    }
  }

  const onRecorded = (rec: Recording) => sendRecording({ blob: rec.blob, key: crypto.randomUUID() })

  const stopLive = useCallback(() => {
    const ctl = liveRef.current
    liveRef.current = null
    ctl?.stop()
    setLiveOn(false)
    setLiveStatus('off')
    setLiveMuted(false)
    micLevel.current = 0
    setPartials((p) => without(p, String(user.id)))
  }, [user.id])

  const startLive = async () => {
    setError(null)
    setHint(null)
    setLiveNote(null)
    const ctl: LiveController = new LiveController({
      url: liveSocketUrl(code, user.id),
      onStatus: (s) => {
        if (liveRef.current === ctl) setLiveStatus(s)
      },
      onEnded: (reason, message) => {
        if (liveRef.current !== ctl) return
        liveRef.current = null
        setLiveOn(false)
        setLiveStatus('off')
        setLiveMuted(false)
        micLevel.current = 0
        if (reason !== 'stopped' && message) setLiveNote(message)
      },
      onError: (_code, message) => setError(message),
      onLevel: (level) => {
        micLevel.current = level
      },
      onMuted: setLiveMuted,
    })
    liveRef.current = ctl
    ctl.setPlaying(playingRef.current !== null)
    setLiveOn(true)
    setLiveStatus('connecting')
    if (!tipSeen()) {
      setPhonesTip(true)
      markTipSeen()
    }
    // Hand the microphone to the live stream; hold-to-talk opens it again on its next press.
    recorder.close()
    try {
      await ctl.start()
    } catch (err) {
      if (liveRef.current === ctl) {
        liveRef.current = null
        setLiveOn(false)
        setLiveStatus('off')
      }
      setError(err instanceof MicError ? err.message : describeError(err))
    }
  }

  const toggleLive = () => {
    if (liveRef.current) stopLive()
    else void startLive()
  }

  // Settings > "Start calls in live mode": turn live on once, as soon as it could be tapped.
  const liveDefaultTried = useRef(false)
  useEffect(() => {
    if (liveDefaultTried.current || !audioReady || !partner || ending || remoteEnded || sending) return
    if (!loadLivePref()) return
    liveDefaultTried.current = true
    if (!liveRef.current) void startLive()
    // startLive is recreated each render; this runs once per call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioReady, partner, ending, remoteEnded, sending])

  const endingRef = useRef(false)
  const end = async () => {
    if (endingRef.current) return
    if (!confirmEnd) {
      setConfirmEnd(true)
      return
    }
    // a ref: a third quick tap lands before React re-renders with `ending`
    endingRef.current = true
    if (liveRef.current) stopLive()
    setEnding(true)
    setError(null)
    try {
      await api.endRoom(code)
      endedRef.current = true
      onEnded({ partnerName: partnerNames(), code, userId: user.id })
    } catch (err) {
      endingRef.current = false
      setEnding(false)
      setConfirmEnd(false)
      setError(describeError(err))
    }
  }

  /** Give up the seat so someone else can join; the call goes on for the others. */
  const leave = () => {
    if (!endedRef.current) {
      liveRef.current?.close()
      liveRef.current = null
      void groupApi.leave(code, user.id).catch(() => {
        /* offline: the seat frees itself when the call ends */
      })
    }
    onLeave()
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareLink(code))
      setCopied(true)
      window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setHint(`Read out the code: ${code}`)
    }
  }

  const shareInvite = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Saath call', text: `Join my Saath call. Code: ${code}`, url: shareLink(code) })
      } catch {
        /* closed */
      }
    } else void copyLink()
  }

  const talkToCompanion = async (language: LangCode) => {
    setCallingCompanion(true)
    setError(null)
    try {
      applyGroup(await groupApi.inviteCompanion(code, language))
    } catch (e) {
      setError(describeError(e))
    } finally {
      setCallingCompanion(false)
    }
  }
  const companionAsked = useRef(false)
  useEffect(() => {
    if (!withCompanion || !audioReady || !isHost || companionAsked.current) return
    companionAsked.current = true
    if (!partner) void talkToCompanion(withCompanion)
  })

  // One level source for the orb: your mic while you hold (or in live mode), otherwise whatever is playing.
  const getLevel = useCallback(() => {
    if (recordingRef.current) return micLevel.current
    const playing = player.getLevel()
    return liveRef.current && playing === 0 ? micLevel.current : playing
  }, [player])
  const onPhase = useCallback((rec: boolean) => {
    recordingRef.current = rec
    setRecording(rec)
    if (!rec) micLevel.current = 0
    else setHint(null)
  }, [])
  const onMicLevel = useCallback((l: number) => {
    micLevel.current = l
  }, [])

  const partnerOnline = partner ? online[String(partner.id)] !== false : false
  const meBusy = processing[String(user.id)] === true
  const myPartial = partials[String(user.id)] ?? ''
  // Whoever else is translating, talking live, or on live (first in join order wins the orb).
  const busyOther = others.find((o) => processing[String(o.id)] === true) ?? null
  const partialOther = others.find((o) => (partials[String(o.id)] ?? '') !== '') ?? null
  const partnerBusy = busyOther !== null
  const partnerPartial = partialOther ? partials[String(partialOther.id)] : ''
  const liveOthers = others.filter((o) => liveUsers[String(o.id)] === true)
  const translatingMine = sending || (liveOn && meBusy)
  const nameOf = (id: Id) => (same(id, user.id) ? 'You' : (people[String(id)]?.name ?? 'Family'))
  const sharer = sharingBy ? people[sharingBy] ?? null : null

  const playingTurn = playingKey !== null ? turns.find((t) => same(t.id, playingKey)) : undefined
  const playingMine = playingTurn ? same(playingTurn.speaker_id, user.id) : false
  const playingName = playingTurn ? nameOf(playingTurn.speaker_id) : (partner?.name ?? 'Family')
  const orbMode: OrbMode = recording
    ? 'you'
    : playingKey !== null
      ? playingMine
        ? 'you'
        : playingTurn
          ? toneOf(playingTurn.speaker_id)
          : 'them'
      : liveOn && myPartial
        ? 'you'
        : translatingMine || partnerBusy
          ? 'thinking'
          : partialOther
            ? toneOf(partialOther.id)
            : 'idle'
  // They have stopped speaking by now: their words are being translated, or Dost is writing hers.
  const busyLabel = (name: string) => (name === DOST ? 'Dost is thinking' : `Translating ${name}’s words`)
  const dost = others.find((o) => o.name === DOST)
  const dostMood =
    ending || remoteEnded
      ? 'resting'
      : recording
        ? 'listening'
        : playingTurn && dost && same(playingTurn.speaker_id, dost.id)
          ? 'talking'
          : dost && processing[String(dost.id)] === true
            ? 'thinking'
            : partialOther || (liveOn && myPartial)
              ? 'listening'
              : 'idle'
  const stateLabel = (() => {
    if (!audioReady) return 'Not started'
    if (ending) return 'Ending call'
    if (recording) return 'You are speaking'
    if (playingKey !== null) return playingMine ? 'Your voice, translated' : `${playingName} is speaking`
    if (liveOn) {
      if (liveStatus === 'connecting') return 'Starting live'
      if (liveStatus === 'reconnecting') return 'Reconnecting'
      if (myPartial) return 'You are speaking'
      if (partialOther) return `${partialOther.name} is speaking`
      if (meBusy) return 'Translating'
      if (busyOther) return busyLabel(busyOther.name)
      return 'Listening…'
    }
    if (sending) return 'Translating'
    if (partialOther) return `${partialOther.name} is speaking`
    if (busyOther) return busyLabel(busyOther.name)
    return partner ? 'Ready' : 'Waiting'
  })()
  // Who is talking right now, for the people strip.
  const speakingId = recording || (liveOn && myPartial)
    ? String(user.id)
    : playingTurn && !playingMine
      ? String(playingTurn.speaker_id)
      : (partialOther ?? busyOther)
        ? String((partialOther ?? busyOther)!.id)
        : null
  const hearsLine = isGroup
    ? 'everyone hears their own language'
    : partner
      ? `${partner.name} hears ${nativeName(partner.language)}`
      : ''
  const invitable = seatsLeft > 0 && !remoteEnded && !ending
  const inviteCount = Math.max(1, maxMembers - 1)

  const statusPill =
    status === 'open' ? null : status === 'closed' ? null : (
      <span className="pill" role="status">
        <span className="dot warn" /> {status === 'connecting' ? 'Connecting' : 'Slow connection'}
      </span>
    )

  const talkHint = (() => {
    if (!audioReady) return ''
    if (ending) return 'Saving the memory of this call…'
    if (liveOn) {
      if (liveMuted) return 'Paused while their voice plays'
      return `Live: just talk${hearsLine ? ` · ${hearsLine}` : ''}`
    }
    if (sending) return 'Translating what you said…'
    // A hint (a reply that failed, a turn someone missed) matters even with the mic off.
    if (hint) return hint
    if (!micOk) return 'Microphone is off. You can still listen.'
    if (!partner) return withCompanion ? 'Dost is joining. You can talk once Dost is here.' : 'Waiting for family. You can talk once they join.'
    const keys = window.matchMedia?.('(pointer: fine)').matches ? ' (Space works too)' : ''
    return `Tap to talk, tap again to send${keys} · ${hearsLine}`
  })()

  // While a dialog covers the room, keyboard focus and screen readers stay in it.
  const micOff = audioReady && !micOk
  const behindGate = joinState === 'joining' || remoteEnded || (!audioReady && joinState === 'ok')

  if (joinState === 'full') {
    return (
      <div className="call-failed call-full">
        <div className="card center-card" role="alert">
          <div className="seat-row" aria-hidden="true">
            {TONES.map((t) => (
              <span className="seat" data-tone={t} key={t} />
            ))}
          </div>
          <h1 className="h2">Room is full</h1>
          <p className="muted">
            Call {code} already has everyone it can hold. Ask someone to leave a seat, or start a new call.
          </p>
          <button className="btn btn-primary btn-block" onClick={onLeave}>
            Back home
          </button>
        </div>
      </div>
    )
  }

  if (joinState === 'left') {
    return (
      <div className="call-failed">
        <div className="card center-card" role="alert">
          <h1 className="h2">You left this call</h1>
          <p className="muted">You left call {code} in another tab. To talk again, join with the same code.</p>
          <button className="btn btn-primary btn-block" onClick={onLeave}>
            Back home
          </button>
        </div>
      </div>
    )
  }

  if (joinState === 'failed') {
    return (
      <div className="call-failed">
        {error && <Notice>{error}</Notice>}
        <div className="card center-card">
          <h1 className="h2">Couldn't open call {code}</h1>
          <p className="muted">Check the code with your family, or start a new call.</p>
          <button className="btn btn-primary btn-block" onClick={onLeave}>
            Back home
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="call" data-waiting={!partner || undefined} onPointerDownCapture={audioReady ? unlockAgain : undefined}>
      <header className="call-head" inert={behindGate}>
        <h1 className="sr-only">
          {partner ? `Call with ${listNames(others.map((o) => o.name))}` : `Call ${code}, waiting for family`}
        </h1>
        <Mark />
        <div className="avatars">
          <Avatar name={user.name} online />
          {isGroup ? (
            <>
              {others.slice(0, 3).map((o) => (
                <Avatar key={String(o.id)} name={o.name} them tone={toneOf(o.id)} online={online[String(o.id)] !== false} />
              ))}
              {others.length > 3 && (
                <span className="avatar empty" aria-hidden="true">
                  +{others.length - 3}
                </span>
              )}
            </>
          ) : partner ? (
            <Avatar name={partner.name} them online={partnerOnline} />
          ) : (
            <Avatar empty />
          )}
        </div>
        <div className="call-title">
          <strong>
            {isGroup ? `You, ${listNames(others.map((o) => o.name))}` : partner ? `You & ${partner.name}` : withCompanion ? 'Dost is joining' : 'Waiting for family'}
          </strong>
          <span>
            <span lang={htmlLang(user.language)}>{nativeName(user.language)}</span>
            {others
              .filter((o, i, all) => o.language !== user.language && all.findIndex((x) => x.language === o.language) === i)
              .map((o, i) => (
                <span key={String(o.id)}>
                  {i === 0 ? ' ⇄ ' : ' · '}
                  <span lang={htmlLang(o.language)}>{nativeName(o.language)}</span>
                </span>
              ))}
            <span className="code-part">
              {' · '}
              <span className="code-tag code-badge">{code}</span>
            </span>
          </span>
        </div>
        <span className="state-chip" data-mode={orbMode}>
          {stateLabel}
        </span>
        {statusPill}
      </header>
      <VideoStage mine={video.mine} back={video.facing === 'environment'} theirs={video.theirs} people={others} getLevel={() => player.getLevel()} dostMood={dostMood} />

      <div className="call-notes" inert={behindGate}>
        {(isGroup || (partner && invitable)) && (
          <ParticipantStrip
            me={user.id}
            people={(isGroup ? [user, ...others] : []).map((u) => ({
              user: u,
              tone: toneOf(u.id),
              online: same(u.id, user.id) || online[String(u.id)] !== false,
              speaking: speakingId === String(u.id),
              live: same(u.id, user.id) ? liveOn : liveUsers[String(u.id)] === true,
            }))}
            seatsLeft={invitable ? seatsLeft : 0}
            onInvite={() => setInviteOpen((v) => !v)}
            inviteOpen={inviteOpen}
          />
        )}
        {inviteOpen && invitable && partner && (
          <div className="invite-panel" role="region" aria-label="Invite family">
            <strong>
              Invite up to {seatsLeft} more family member{seatsLeft === 1 ? '' : 's'}
            </strong>
            <span className="muted">
              They open the link or type the code <span className="code-tag">{code}</span> and hear everyone in their
              own language.
            </span>
            <div className="btn-row">
              <button className="btn btn-ghost" onClick={copyLink}>
                <CopyIcon /> {copied ? 'Copied' : 'Copy link'}
              </button>
              <button className="btn btn-ghost" onClick={shareInvite}>
                <ShareIcon /> Share
              </button>
            </div>
          </div>
        )}
        {error && (
          <Notice
            onClose={() => {
              setError(null)
              setUnsent(null)
            }}
            onRetry={unsent ? () => void sendRecording(unsent) : undefined}
            retryLabel="Send again"
          >
            {error}
          </Notice>
        )}
        {micOff && (
          <Notice kind="info" onRetry={() => void joinAudio()} retryLabel="Turn on microphone" busy={unlocking}>
            {micWhy} Type below and your family will hear it.
          </Notice>
        )}
        {audioBlocked && (
          <Notice kind="info" onRetry={unlockAgain} retryLabel="Play replies">
            Your browser paused the sound. Tap to hear the replies.
          </Notice>
        )}

        {starters.length > 0 && (
          <details className="starters">
            <summary>
              <SparkIcon width={16} height={16} className="tint-them" /> Things to talk about
            </summary>
            <div className="chips">
              {starters.map((s, i) => (
                <span className="chip" key={i}>
                  {s}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>

      <div className="feed" ref={feedRef} aria-live="polite" aria-relevant="additions" inert={behindGate}>
        {turns.length === 0 && shares.length === 0 && !partnerBusy && !sending && !sharingMine && !sharer && (
          <div className="feed-empty">
            {partner ? (
              <>
                <p className="feed-title">
                  Say <em>hello</em>.
                </p>
                {micOff ? (
                  <p className="muted">Type below. They will hear it in their own language.</p>
                ) : (
                  <p className="muted">
                    Tap the button and speak in <span lang={htmlLang(user.language)}>{nativeName(user.language)}</span>. Tap
                    again to send. Or hold the button while you speak.{' '}
                    {isGroup ? (
                      <>Everyone will hear it in their own language{user.voice_id ? ', in your voice.' : '.'}</>
                    ) : (
                      <>
                        {partner.name} will hear it in{' '}
                        <span lang={htmlLang(partner.language)}>{nativeName(partner.language)}</span>
                        {user.voice_id ? ', in your voice.' : '.'}
                      </>
                    )}
                  </p>
                )}
              </>
            ) : withCompanion ? (
              <>
                <p className="feed-title">
                  Dost is <em className="them">joining</em>
                </p>
                <p className="muted">Dost is an AI companion. Your call starts as soon as Dost arrives.</p>
              </>
            ) : (
              <>
                <p className="feed-title">
                  Invite <em className="them">family</em>
                </p>
                <p className="muted">
                  Invite up to {inviteCount} family member{inviteCount === 1 ? '' : 's'}. Send them this code; they open
                  the link and join from their phone.
                </p>
                <div className="code-big code-tiles" data-tilt-card="8">
                  <span className="sr-only">{code}</span>
                  <span className="code-tile-row" aria-hidden="true">
                    {code.split('').map((ch, i) => (
                      <span className="code-tile" key={i} style={{ ['--i' as string]: i }}>
                        <b>{ch}</b>
                      </span>
                    ))}
                  </span>
                </div>
                <div className="btn-row center">
                  <button className="btn btn-primary" onClick={shareInvite}>
                    <ShareIcon /> Share link
                  </button>
                  <button className="btn btn-ghost" onClick={copyLink}>
                    <CopyIcon /> {copied ? 'Copied' : 'Copy link'}
                  </button>
                  <a className="btn btn-ghost" href={`${shareLink(code)}&as=second`} target="_blank" rel="noopener">
                    Trying it alone? Open the other phone
                  </a>
                </div>
                {isHost && (
                  <div className="companion">
                    <p className="muted">No one free right now?</p>
                    <div className="companion-row">
                      <select
                        className="input settings-select"
                        aria-label="Dost speaks"
                        value={companionLanguage}
                        disabled={callingCompanion}
                        onChange={(e) => isLangCode(e.target.value) && setCompanionLanguage(e.target.value)}
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code} lang={htmlLang(l.code)}>
                            {l.native === l.english ? l.english : `${l.native} · ${l.english}`}
                          </option>
                        ))}
                      </select>
                      <button className="btn btn-ghost" onClick={() => void talkToCompanion(companionLanguage)} disabled={callingCompanion}>
                        {callingCompanion ? 'Calling Dost…' : 'Talk to Dost, our AI'}
                      </button>
                    </div>
                    <p className="faint">Dost is an AI. It can look things up on the web. It can make mistakes. It is not a doctor or counsellor.</p>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {mergeFeed(turns, shares).map((item) => {
          if (item.kind === 'share') {
            const sh = item.share
            const key = `share-${sh.id}`
            return (
              <ShareCard
                key={key}
                share={sh}
                mine={same(sh.sharer_id, user.id)}
                sharerName={nameOf(sh.sharer_id)}
                playing={playingKey === key}
                reading={readingId !== null && same(readingId, sh.id)}
                onRead={() => void readShare(sh)}
              />
            )
          }
          const t = item.turn as TurnWithLanguage
          const cap = roman ? captions[String(t.id)] : undefined
          const mine = same(t.speaker_id, user.id)
          const url = audioUrl(t.audio_url)
          const playing = playingKey !== null && same(playingKey, t.id)
          const missing = t.rendition_missing === true && !mine
          return (
            <article
              key={String(t.id)}
              className={`bubble${mine ? ' mine' : ''}${playing ? ' playing' : ''}`}
              data-tone={toneOf(t.speaker_id)}
            >
              <div className={mine || !isGroup ? 'who sr-only' : 'who'}>{nameOf(t.speaker_id)}</div>
              {t.transcript && t.transcript.trim() !== t.translation?.trim() && (
                <p className="original" lang={htmlLang(t.source_language)}>
                  {t.transcript}
                </p>
              )}
              {cap?.transcript && <p className="roman roman-original">{cap.transcript}</p>}
              {missing ? (
                <>
                  <p className="translation missing">Not translated into your language this time.</p>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={translatingId !== null}
                    onClick={() => void translateForMe(t.id)}
                  >
                    {translatingId !== null && same(translatingId, t.id) ? 'Translating…' : 'Translate for me'}
                  </button>
                </>
              ) : (
                <p className="translation" lang={htmlLang(t.target_language)}>
                  {t.translation || '…'}
                </p>
              )}
              {!missing && cap?.translation && <p className="roman roman-translation">{cap.translation}</p>}
              <div className="meta">
                {(url || (!mine && !missing && t.translation)) && (
                  <button
                    type="button"
                    className="replay"
                    onClick={() => player.playNow(clipOf(t))}
                    title={t.voice === 'cloned' ? 'AI voice, watermarked by Sarvam' : undefined}
                  >
                    {playing ? <SpeakerIcon /> : <PlayIcon />} {playing ? 'Playing' : 'Replay'}
                  </button>
                )}
                <Timings t={t.timings_ms} />
              </div>
            </article>
          )
        })}

        {translatingMine && (
          <div className="bubble mine pending">
            <div className="who">
              You<span className="sr-only">: translating your message</span>
            </div>
            <span className="typing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        {sharingMine && (
          <div className="share-card mine pending">
            <div className="who">You · reading the photo</div>
            <span className="typing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        {sharer && (
          <div className="share-card pending">
            <div className="who">{sharer.name} is sharing a photo…</div>
            <span className="typing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        {others
          .filter((o) => processing[String(o.id)] === true || early[String(o.id)])
          .map((o) => (
            // Not read out here: the voice, then the turn itself, say the same words.
            <div className="bubble pending" data-tone={toneOf(o.id)} key={`busy-${String(o.id)}`} aria-live={early[String(o.id)] ? 'off' : undefined}>
              <div className="who">{early[String(o.id)] ? `${o.name} · voice on its way` : `${busyLabel(o.name)}…`}</div>
              {early[String(o.id)] && (
                <p className="translation" lang={htmlLang(user.language)}>
                  {early[String(o.id)]}
                </p>
              )}
              <span className="typing">
                <i />
                <i />
                <i />
              </span>
            </div>
          ))}
      </div>

      {(typing || micOff) && (
        <div className="call-type" inert={behindGate}>
          <TypeBox
            language={user.language}
            value={draft}
            onChange={setDraft}
            onSend={() => void sendText()}
            busy={sending}
            disabled={!partner || recording || ending || remoteEnded}
            autoFocus={typing}
          />
        </div>
      )}

      <ReactionPops pops={pops} nameOf={nameOf} toneOf={toneOf} />

      <div className="talk-dock" inert={behindGate}>
        <div className="talk-row">
          <div className="orb-stage">
            <VoiceOrb mode={orbMode} getLevel={getLevel} rings flat={easyModeOn()} />
            <HoldToTalk
              recorder={recorder}
              variant="orb"
              disabled={!audioReady || !micOk || sending || ending || liveOn}
              label={liveOn ? 'Live mode is on' : `Tap or hold to talk${isGroup ? ' to everyone' : partner ? ` to ${partner.name}` : ''}`}
              onRecorded={onRecorded}
              onTooShort={() => setHint('That was too short. Tap to talk, tap again to send. Or hold the button while you speak.')}
              onError={(err) => setError(err instanceof MicError ? err.message : describeError(err))}
              onPhase={onPhase}
              onLevel={onMicLevel}
            />
          </div>
          <CallExtras
            slow={slow}
            onSlow={toggleSlow}
            typing={typing}
            onTyping={micOff ? null : () => setTyping((v) => !v)}
            onReact={react}
            disabled={!partner || ending || remoteEnded}
          >
            <div className="share-bar">
              <button
                type="button"
                className="btn btn-ghost share-btn"
                onClick={pickFile}
                disabled={!partner || sharingMine || ending || remoteEnded}
                title={partner ? 'Share a photo of a recipe, letter or notice' : 'Share once family has joined'}
              >
                <PhotoIcon width={16} height={16} /> {sharingMine ? 'Reading photo…' : 'Share photo'}
              </button>
              <input
                ref={fileRef}
                className="sr-only"
                type="file"
                accept={SHARE_ACCEPT}
                onChange={onFile}
                aria-label="Choose a photo or PDF page to share"
                tabIndex={-1}
              />
              <label className="caption-toggle">
                <input type="checkbox" checked={roman} onChange={toggleRoman} />
                <span>Roman captions</span>
              </label>
            </div>
          </CallExtras>
        </div>
        {(myPartial || partnerPartial) && (
          <div className="live-captions" aria-live="polite">
            {others
              .filter((o) => partials[String(o.id)])
              .map((o) => (
                <p className="live-caption them" data-tone={toneOf(o.id)} lang={htmlLang(o.language)} key={String(o.id)}>
                  <span className="live-who">{o.name}</span> {partials[String(o.id)]}
                </p>
              ))}
            {myPartial && (
              <p className="live-caption you" lang={htmlLang(user.language)}>
                <span className="live-who">You</span> {myPartial}
              </p>
            )}
          </div>
        )}
        <div className="live-row">
          <button
            type="button"
            role="switch"
            aria-checked={liveOn}
            className={`live-switch${liveOn ? ' on' : ''}${liveMuted ? ' muted' : ''}`}
            data-status={liveStatus}
            onClick={toggleLive}
            disabled={!audioReady || !partner || ending || remoteEnded || (!liveOn && sending)}
            title={partner ? 'Live: talk hands-free, no button to hold' : 'Live mode opens once family has joined'}
          >
            <span className="live-knob" aria-hidden="true" />
            <span className="dock-ico">
              <WaveIcon />
            </span>
            <span className="live-label">Live</span>
          </button>
          {liveOthers.length > 0 && (
            <span className="live-peer">
              {listNames(liveOthers.map((o) => o.name))} {liveOthers.length === 1 ? 'is' : 'are'} on live
            </span>
          )}
        </div>
        {!liveOn && liveNote && (
          <p className="live-tip live-note" role="status">
            {liveNote}
          </p>
        )}
        {liveOn && phonesTip && (
          <p className="live-tip" role="note">
            Headphones recommended, so Saath does not hear {isGroup ? "your family's voices" : partner ? `${partner.name}'s voice` : 'their voice'} from
            your speaker.{' '}
            <button type="button" className="live-tip-close" onClick={() => setPhonesTip(false)}>
              OK
            </button>
          </p>
        )}
        <div className="talk-hint" aria-live="polite">
          {talkHint}
        </div>
        <div className="call-actions">
          {video.supported && (
            <button
              type="button"
              className="btn btn-ghost camera-btn"
              onClick={() => void video.toggle()}
              disabled={video.starting || ending || remoteEnded}
              aria-pressed={video.mine !== null}
              aria-label={video.mine ? 'Turn video off' : 'Turn video on'}
              title="Only your own picture. Everyone chooses for themselves."
            >
              <span className="dock-ico">{video.mine ? <VideoIcon /> : <VideoOffIcon />}</span>
              <span className="camera-words">Video</span>
            </button>
          )}
          {video.mine && video.canFlip && (
            <button
              type="button"
              className="btn btn-ghost camera-btn"
              onClick={() => void video.flip()}
              disabled={video.starting || ending || remoteEnded}
              aria-label={video.facing === 'user' ? 'Flip to the back camera' : 'Flip to the front camera'}
            >
              <span className="dock-ico"><FlipIcon /></span>
              <span className="camera-words">Flip</span>
            </button>
          )}
          {others.length !== 1 && (
            <button className="btn btn-ghost" onClick={leave} disabled={ending}>
              {isGroup ? 'Leave, others stay' : 'Leave'}
            </button>
          )}
          <button className="btn btn-danger" onClick={end} disabled={ending} aria-live="polite">
            <PhoneOffIcon /> {easyWords ? `${easyT(user.language, 'end')}${confirmEnd ? '?' : ''}` : ending ? 'Ending call…' : confirmEnd ? 'Tap again to end' : 'End call'}
          </button>
        </div>
      </div>

      {!audioReady && joinState === 'ok' && !remoteEnded && (
        <div className="gate" role="dialog" aria-modal="true" aria-labelledby="gate-title">
          <div className="card rise">
            <VoiceOrb mode="idle" className="gate-orb" flat />
            <h2 className="h2" id="gate-title">
              {easyWords ? `${easyT(user.language, 'hello')}, ${user.name}` : 'Ready to talk?'}
            </h2>
            {!easyWords && (
              <p className="muted">
                Tap once so your phone can play {isGroup ? "your family's voices" : partner ? `${partner.name}'s voice` : 'their voice'} and
                use your microphone.
              </p>
            )}
            {!easyWords && others.some((o) => o.language !== user.language) && <p>Speak your language, they hear theirs.</p>}
            <button className="btn btn-primary btn-block" onClick={joinAudio} disabled={unlocking} autoFocus>
              {easyWords ? easyT(user.language, unlocking ? 'loading' : 'join') : unlocking ? 'Getting ready…' : 'Join with audio'}
            </button>
          </div>
        </div>
      )}

      {joinState === 'joining' && (
        <div className="gate" aria-busy="true">
          <p className="muted">Opening call {code}…</p>
        </div>
      )}

      {remoteEnded && (
        <div className="gate" role="dialog" aria-modal="true" aria-labelledby="ended-title">
          <div className="card rise">
            <h2 className="h2" id="ended-title">
              The call has ended
            </h2>
            <p className="muted">Its memory is saved under past calls.</p>
            <button
              className="btn btn-primary btn-block"
              autoFocus
              onClick={() => onEnded({ partnerName: partnerNames(), code, userId: user.id })}
            >
              Continue
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
