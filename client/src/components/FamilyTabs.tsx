/** The parts of the Family page. They are separate screens, so this is navigation, not an ARIA tab list. */
export function FamilyTabs({
  current,
  onPeople,
  onContacts,
  onChats,
}: {
  current: 'people' | 'contacts' | 'chats'
  onPeople?: () => void
  onContacts?: () => void
  onChats?: () => void
}) {
  const tab = (key: 'people' | 'contacts' | 'chats', label: string, onClick?: () => void) => (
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
      {tab('contacts', 'Contacts', onContacts)}
      {tab('chats', 'Chat', onChats)}
    </nav>
  )
}
