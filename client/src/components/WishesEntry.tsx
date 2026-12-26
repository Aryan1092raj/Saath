import type { Upcoming } from '../lib/wishesApi'
import { groupUpcoming } from '../lib/wishesApi'
import type { WishPreset } from '../screens/Wishes'
import { CheckIcon, MemoryIcon } from './Icons'
import { OccasionIcon } from './OccasionIcon'
import '../wishes.css'

/** Family card: what's coming up (birthdays, festivals) with "Send a wish", and the memory book. */
export function WishesEntry({
  upcoming,
  skip,
  onWish,
  onOpenBook,
}: {
  upcoming: Upcoming[]
  /** The row already shown at the top of the page. */
  skip?: string
  onWish: (preset?: WishPreset) => void
  onOpenBook?: () => void
}) {
  const shown = groupUpcoming(upcoming)
    .filter((u) => u.key !== skip)
    .slice(0, 3)
  return (
    <section className="card wishes-entry" aria-labelledby="wishes-entry-title">
      <div className="card-title">
        <h2 className="h2" id="wishes-entry-title">
          Coming up
        </h2>
        <span className="spacer" />
        {onOpenBook && (
          <button type="button" className="btn-link wishes-entry-book" onClick={onOpenBook}>
            <MemoryIcon width={16} height={16} /> Memory book
          </button>
        )}
      </div>
      {shown.length > 0 ? (
        <ul className="upcoming-list">
          {shown.map((u) => (
            <li key={u.key}>
              <OccasionIcon occasion={u.occasion} width={18} height={18} />
              <span>
                {u.text}
                {u.kind === 'festival' && <span className="faint"> · {u.names.join(', ')}</span>}
              </span>
              {u.wished ? (
                <span className="faint wished">
                  <CheckIcon width={14} height={14} /> Wished
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onWish({ userId: u.target.user.id, occasion: u.occasion })}
                  aria-label={`Send ${u.target.displayName} a ${u.target.label} wish`}
                >
                  Send a wish
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">A festival, a birthday, or just because: send family a warm wish, in their language and your voice.</p>
      )}
      <button type="button" className="btn-link wishes-entry-any" onClick={() => onWish()}>
        {shown.length > 0 ? 'Send any other wish' : 'Send a wish'}
      </button>
    </section>
  )
}
