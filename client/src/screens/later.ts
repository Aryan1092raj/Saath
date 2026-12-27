import { lazy, type ComponentType } from 'react'

type Rest = typeof import('./rest')

let rest: Rest | undefined
let loading: Promise<Rest> | undefined

/** Fetches every screen the first page doesn't need. Safe to call again: a failed try is not kept. */
export function loadRest(): Promise<Rest> {
  loading ??= import('./rest').then(
    (m) => (rest = m),
    (err: unknown) => {
      loading = undefined
      throw err
    },
  )
  return loading
}

/** Once the file is here the screen draws at once, so a page change never flashes "Loading". */
function later<P>(pick: (m: Rest) => ComponentType<P>) {
  type Loaded = { default: ComponentType<P> }
  return lazy((): Promise<Loaded> => {
    if (!rest) return loadRest().then((m) => ({ default: pick(m) }))
    const now = { default: pick(rest) }
    return { then: (done: (m: Loaded) => void) => done(now) } as unknown as Promise<Loaded>
  })
}

export const CallRoom = later((m) => m.CallRoom)
export const Care = later((m) => m.Care)
export const Chats = later((m) => m.Chats)
export const Contacts = later((m) => m.Contacts)
export const FamilyPage = later((m) => m.FamilyPage)
export const FamilyTime = later((m) => m.FamilyTime)
export const Faq = later((m) => m.Faq)
export const Guide = later((m) => m.Guide)
export const History = later((m) => m.History)
export const Letters = later((m) => m.Letters)
export const MemoryBook = later((m) => m.MemoryBook)
export const NotFound = later((m) => m.NotFound)
export const Notes = later((m) => m.Notes)
export const RecordNote = later((m) => m.RecordNote)
export const Schedules = later((m) => m.Schedules)
export const Settings = later((m) => m.Settings)
export const Summary = later((m) => m.Summary)
export const VoiceSetup = later((m) => m.VoiceSetup)
export const Wishes = later((m) => m.Wishes)
export const Privacy = later((m) => m.Privacy)
export const Terms = later((m) => m.Terms)
export const DostLive = later((m) => m.DostLive)
export const Tour = later((m) => m.Tour)
