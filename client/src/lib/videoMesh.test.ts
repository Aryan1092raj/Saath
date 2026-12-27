import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoMesh, type RtcData } from './videoMesh'

class FakePc {
  static all: FakePc[] = []
  connectionState = 'new'
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: unknown = null
  candidates: unknown[] = []
  tracks: unknown[] = []
  static refuse = false
  senders: { track: unknown; replaceTrack: (t: unknown) => Promise<void> }[] = []
  onconnectionstatechange: (() => void) | null = null
  ontrack: ((e: unknown) => void) | null = null
  onicecandidate: ((e: unknown) => void) | null = null
  constructor() {
    FakePc.all.push(this)
  }
  addTrack(t: unknown) {
    this.tracks.push(t)
    const sender = {
      track: t,
      replaceTrack: async (next: unknown) => {
        if (FakePc.refuse) throw new Error('refused')
        sender.track = next
      },
    }
    this.senders.push(sender)
  }
  getSenders() {
    return this.senders
  }
  async setLocalDescription() {
    this.localDescription = { type: this.remoteDescription ? 'answer' : 'offer', sdp: 'v=0' }
  }
  async setRemoteDescription(d: unknown) {
    this.remoteDescription = d
  }
  async addIceCandidate(c: unknown) {
    if (!this.remoteDescription) throw new Error('too early')
    this.candidates.push(c)
  }
  close() {
    this.connectionState = 'closed'
  }
}

const camera = { getVideoTracks: () => ['picture'] } as unknown as MediaStream
const settle = () => new Promise((r) => setTimeout(r, 5))

/** Two or more people whose messages reach each other the way the server passes them on. */
function family(ids: number[]) {
  const seen: Record<number, Record<string, MediaStream>> = {}
  const sent: { from: number; to: number; data: RtcData }[] = []
  const people = new Map<number, VideoMesh>()
  const add = (id: number) =>
    people.set(
      id,
      new VideoMesh(
        (to, data) => {
          sent.push({ from: id, to: Number(to), data })
          people.get(Number(to))?.handle(id, data)
        },
        (s) => (seen[id] = s),
      ),
    )
  ids.forEach(add)
  return { people, seen, sent, add }
}

describe('VideoMesh', () => {
  beforeEach(() => {
    FakePc.all = []
    FakePc.refuse = false
    vi.stubGlobal('RTCPeerConnection', FakePc)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sends the camera to everyone and shows it until it is turned off', async () => {
    const f = family([1, 2, 3])
    f.people.get(1)!.start(camera, [2, 3])
    await settle()
    expect(f.sent.filter((m) => m.data.kind === 'answer').map((m) => m.from)).toEqual([2, 3])
    const watching = FakePc.all.filter((p) => p.ontrack)
    expect(watching).toHaveLength(2)
    watching.forEach((p) => p.ontrack!({ streams: [camera] }))
    expect(f.seen[2]).toEqual({ '1': camera })

    f.people.get(1)!.stop([2, 3])
    expect(f.seen[2]).toEqual({})
    expect(FakePc.all.every((p) => p.connectionState === 'closed')).toBe(true)
  })

  it('reaches someone who joins later, and nobody while the camera is off', async () => {
    const f = family([1])
    f.people.get(1)!.hello(2)
    expect(f.sent).toEqual([])
    f.people.get(1)!.start(camera, [])
    f.add(2)
    f.people.get(1)!.hello(2)
    await settle()
    expect(f.sent.map((m) => m.data.kind)).toEqual(['hello', 'want', 'offer', 'answer'])
  })

  it('keeps candidates that arrive before their description', async () => {
    const sent: RtcData[] = []
    const m = new VideoMesh((_, d) => sent.push(d), () => undefined)
    m.start(camera, [2])
    m.handle(2, { kind: 'want', from: 'tab-b', to: m.tab })
    m.handle(2, { kind: 'ice', from: 'tab-b', to: m.tab, camera: false, ice: { candidate: 'a' } })
    m.handle(2, { kind: 'answer', from: 'tab-b', to: m.tab, sdp: { type: 'answer', sdp: 'v=0' } })
    await settle()
    expect(FakePc.all[0].candidates).toEqual([{ candidate: 'a' }])
  })

  it('offers again after a lost connection, and ignores messages for another tab', async () => {
    const f = family([1, 2])
    f.people.get(1)!.start(camera, [2])
    await settle()
    const [first] = FakePc.all
    first.connectionState = 'failed'
    first.onconnectionstatechange!()
    await settle()
    expect(f.sent.filter((m) => m.data.kind === 'offer')).toHaveLength(2)
    const before = FakePc.all.length
    f.people.get(1)!.handle(2, { kind: 'want', from: 'x', to: 'someone-elses-tab' })
    expect(FakePc.all).toHaveLength(before)
  })

  it('stops sending to someone who left the call', async () => {
    const f = family([1, 2, 3])
    f.people.get(1)!.start(camera, [2, 3])
    await settle()
    f.people.get(1)!.drop(2)
    expect(FakePc.all.filter((p) => p.tracks.length && p.connectionState !== 'closed')).toHaveLength(1)
  })

  it.each([false, true])('shows the other camera to everyone (swap refused: %s)', async (refuse) => {
    const picture = (id: string) => ({ getVideoTracks: () => [{ id, kind: 'video' }] }) as unknown as MediaStream
    const f = family([1, 2, 3])
    f.people.get(1)!.start(picture('front'), [2, 3])
    await settle()
    const before = FakePc.all.length
    FakePc.refuse = refuse
    await f.people.get(1)!.swap(picture('back'))
    await settle()
    expect(FakePc.all.length > before).toBe(refuse) // a new connection only when the swap was refused
    const sending = FakePc.all.filter((p) => p.senders.length && p.connectionState !== 'closed')
    expect(sending.map((p) => (p.senders[0].track as { id: string }).id)).toEqual(['back', 'back'])
  })
})
