/** The two halves of the Family page. They are separate screens, so this is navigation, not an ARIA tab list. */
export function FamilyTabs({
  current,
  onPeople,
  onChats,
}: {
  current: 'people' | 'chats'
  onPeople?: () => void
  onChats?: () => void
}) {
  const tab = (key: 'people' | 'chats', label: string, onClick?: () => void) => (
    <button
      type="button"
      className={`notes-tab${current === key ? ' active' : ''}`}
      aria-current={current === key ? 'page' : undefined}
      onClick={current === key ? undefined : onClick}
    >
      {label}
    </button>
  )
  return (
    <nav className="notes-tabs" aria-label="Family">
      {tab('people', 'People', onPeople)}
      {tab('chats', 'Chat', onChats)}
    </nav>
  )
}
