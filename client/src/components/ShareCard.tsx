import { useState, type SVGProps } from 'react'
import { htmlLang, nativeName } from '../lib/languages'
import type { Share } from '../lib/shareApi'
import { PlayIcon, SpeakerIcon } from './Icons'

export const PhotoIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg
    width={p.width ?? 24}
    height={p.height ?? 24}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    {...p}
  >
    <rect x="3" y="5" width="18" height="15" rx="2.5" />
    <circle cx="9" cy="11" r="2" />
    <path d="m21 17-5-5-8 8" />
  </svg>
)

/** A shared photo or PDF page in the call feed: thumbnail, translation large, original folded away. */
export function ShareCard({
  share,
  mine,
  sharerName,
  playing,
  reading,
  onRead,
}: {
  share: Share
  mine: boolean
  sharerName: string
  playing: boolean
  reading: boolean
  onRead: () => void
}) {
  const [broken, setBroken] = useState(false)
  return (
    <article className={`share-card${mine ? ' mine' : ''}${playing ? ' playing' : ''}`} aria-label={`${sharerName} shared a ${share.kind === 'pdf' ? 'page' : 'photo'}`}>
      <div className="who">{mine ? 'You shared' : `${sharerName} shared`}</div>
      <div className="share-body">
        {share.image_url && !broken ? (
          <a className="share-thumb" href={share.image_url} target="_blank" rel="noopener noreferrer">
            <img
              src={share.image_url}
              alt="The shared photo, opens in a new tab"
              width={72}
              height={72}
              loading="lazy"
              decoding="async"
              onError={() => setBroken(true)}
            />
          </a>
        ) : share.kind !== 'pdf' ? (
          <div className="share-thumb share-thumb-pdf" aria-hidden="true">
            <PhotoIcon width={22} height={22} />
          </div>
        ) : (
          <div className="share-thumb share-thumb-pdf" aria-hidden="true">
            PDF
          </div>
        )}
        <p className="share-translation" lang={htmlLang(share.target_language)}>
          {share.translation}
        </p>
      </div>
      {share.original_text && share.original_text !== share.translation && (
        <details className="share-original">
          <summary>
            Original{share.source_language ? ` · ${nativeName(share.source_language)}` : ''}
          </summary>
          <p lang={htmlLang(share.source_language)}>{share.original_text}</p>
        </details>
      )}
      <div className="meta">
        <button type="button" className="replay" onClick={onRead} disabled={reading}>
          {playing ? <SpeakerIcon /> : <PlayIcon />} {reading ? 'Getting voice…' : playing ? 'Reading' : 'Read it to me'}
        </button>
        <span className="share-lang">{nativeName(share.target_language)}</span>
        {share.truncated && <span className="share-note">Long text, first part only</span>}
      </div>
    </article>
  )
}
