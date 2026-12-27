import type { Id } from './api'

/**
 * Pictures for a call, sent straight between browsers. The sound stays Saath's translated voice,
 * so no audio track is ever added here.
 *
 * Each direction has its own connection: whoever has a camera on offers, whoever watches answers.
 * Both sides can never offer on the same connection, so there are no offer collisions to solve.
 *
 *   camera -> all    {kind: 'hello'}   my camera is on (sent again when someone arrives)
 *   viewer -> camera {kind: 'want'}    send it to this tab
 *   camera -> viewer {kind: 'offer'}   viewer -> camera {kind: 'answer'}
 *   both ways        {kind: 'ice'}
 *   camera -> all    {kind: 'bye'}     camera off
 *
 * `from` and `to` are tab ids, because one person can have the call open twice.
 */
export type RtcKind = 'hello' | 'want' | 'offer' | 'answer' | 'ice' | 'bye'

export interface RtcData {
  kind: RtcKind
  from: string
  to?: string
  /** For 'ice': true when the sender of this message is the one with the camera. */
  camera?: boolean
  sdp?: RTCSessionDescriptionInit
  ice?: RTCIceCandidateInit
}

interface Link {
  userId: Id
  tab: string
  pc: RTCPeerConnection
  /** Candidates that came before the description they belong to. */
  early: RTCIceCandidateInit[]
  /** Descriptions and candidates are applied one after another. */
  queue: Promise<void>
}

export class VideoMesh {
  readonly tab: string = crypto.randomUUID()
  iceServers: RTCIceServer[] = []
  private camera: MediaStream | null = null
  private readonly outgoing = new Map<string, Link>()
  private readonly incoming = new Map<string, Link>()
  private readonly streams = new Map<string, { userId: Id; stream: MediaStream }>()

  constructor(
    private readonly send: (to: Id, data: RtcData) => void,
    /** Everyone whose picture is showing now, by user id. */
    private readonly onStreams: (streams: Record<string, MediaStream>) => void,
  ) {}

  start(camera: MediaStream, others: Id[]): void {
    this.camera = camera
    others.forEach((id) => this.hello(id))
  }

  /** Someone arrived or came back: tell them about our camera. */
  hello(userId: Id): void {
    if (this.camera) this.send(userId, { kind: 'hello', from: this.tab })
  }

  /** Another camera for the same picture. It is swapped in place, so no connection is made again. */
  async swap(camera: MediaStream): Promise<void> {
    this.camera = camera
    const [track] = camera.getVideoTracks()
    await Promise.all(
      [...this.outgoing.values()].map(async (link) => {
        const sender = link.pc.getSenders().find((s) => s.track?.kind === 'video')
        try {
          await sender?.replaceTrack(track)
        } catch {
          this.offer(link.userId, link.tab, camera) // this phone needs a new connection for it
        }
      }),
    )
  }

  stop(others: Id[]): void {
    if (!this.camera) return
    this.camera = null
    others.forEach((id) => this.send(id, { kind: 'bye', from: this.tab }))
    for (const link of this.outgoing.values()) link.pc.close()
    this.outgoing.clear()
  }

  /** They gave up their seat: stop sending to them and drop their picture. */
  drop(userId: Id): void {
    for (const [tab, link] of this.outgoing) if (String(link.userId) === String(userId)) this.closeOut(tab)
    for (const [tab, link] of this.incoming) if (String(link.userId) === String(userId)) this.closeIn(tab)
  }

  close(): void {
    this.camera = null
    for (const link of [...this.outgoing.values(), ...this.incoming.values()]) link.pc.close()
    this.outgoing.clear()
    this.incoming.clear()
    this.streams.clear()
  }

  handle(userId: Id, data: RtcData): void {
    if (data.to && data.to !== this.tab) return
    const from = data.from
    switch (data.kind) {
      case 'hello': {
        const state = this.incoming.get(from)?.pc.connectionState
        if (state !== 'connected' && state !== 'connecting') this.send(userId, { kind: 'want', from: this.tab, to: from })
        return
      }
      case 'want':
        if (this.camera) this.offer(userId, from, this.camera)
        return
      case 'offer':
        if (data.sdp) this.answer(userId, from, data.sdp)
        return
      case 'answer': {
        const link = this.outgoing.get(from)
        if (link && data.sdp) this.describe(link, data.sdp)
        return
      }
      case 'ice': {
        const link = (data.camera ? this.incoming : this.outgoing).get(from)
        if (!link || !data.ice) return
        const ice = data.ice
        this.run(link, async () => {
          if (link.pc.remoteDescription) await link.pc.addIceCandidate(ice)
          else link.early.push(ice)
        })
        return
      }
      case 'bye':
        this.closeIn(from)
    }
  }

  private link(userId: Id, tab: string, camera: boolean): Link {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers })
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send(userId, { kind: 'ice', from: this.tab, to: tab, camera, ice: e.candidate.toJSON() })
    }
    return { userId, tab, pc, early: [], queue: Promise.resolve() }
  }

  private offer(userId: Id, tab: string, camera: MediaStream): void {
    this.closeOut(tab)
    const link = this.link(userId, tab, true)
    this.outgoing.set(tab, link)
    link.pc.onconnectionstatechange = () => {
      if (link.pc.connectionState !== 'failed' || this.outgoing.get(tab) !== link) return
      // The network changed, or that tab is gone. Offer again; nobody answers if it is gone.
      this.closeOut(tab)
      this.send(userId, { kind: 'bye', from: this.tab, to: tab })
      this.hello(userId)
    }
    camera.getVideoTracks().forEach((t) => link.pc.addTrack(t, camera))
    this.run(link, async () => {
      await link.pc.setLocalDescription()
      this.sendDescription(link, 'offer')
    })
  }

  private answer(userId: Id, tab: string, sdp: RTCSessionDescriptionInit): void {
    this.closeIn(tab)
    const link = this.link(userId, tab, false)
    this.incoming.set(tab, link)
    link.pc.ontrack = (e) => {
      if (this.incoming.get(tab) !== link) return
      this.streams.set(tab, { userId, stream: e.streams[0] ?? new MediaStream([e.track]) })
      this.changed()
    }
    link.pc.onconnectionstatechange = () => {
      if (link.pc.connectionState === 'failed' && this.incoming.get(tab) === link) this.closeIn(tab)
    }
    this.describe(link, sdp)
    this.run(link, async () => {
      await link.pc.setLocalDescription()
      this.sendDescription(link, 'answer')
    })
  }

  private describe(link: Link, sdp: RTCSessionDescriptionInit): void {
    this.run(link, async () => {
      await link.pc.setRemoteDescription(sdp)
      for (const ice of link.early.splice(0)) await link.pc.addIceCandidate(ice)
    })
  }

  private sendDescription(link: Link, kind: 'offer' | 'answer'): void {
    const sdp = link.pc.localDescription
    if (sdp) this.send(link.userId, { kind, from: this.tab, to: link.tab, sdp: { type: sdp.type, sdp: sdp.sdp } })
  }

  private run(link: Link, step: () => Promise<void>): void {
    link.queue = link.queue.then(step).catch((err) => {
      // A picture that fails never touches the call; a closed connection lands here too.
      if (link.pc.connectionState !== 'closed') console.warn('video:', err)
    })
  }

  private closeOut(tab: string): void {
    this.outgoing.get(tab)?.pc.close()
    this.outgoing.delete(tab)
  }

  private closeIn(tab: string): void {
    this.incoming.get(tab)?.pc.close()
    this.incoming.delete(tab)
    if (this.streams.delete(tab)) this.changed()
  }

  private changed(): void {
    this.onStreams(Object.fromEntries([...this.streams.values()].map((s) => [String(s.userId), s.stream])))
  }
}
