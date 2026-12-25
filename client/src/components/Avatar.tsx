export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = Array.from(parts[0])[0] ?? ''
  const second = parts.length > 1 ? (Array.from(parts[parts.length - 1])[0] ?? '') : ''
  return (first + second).toUpperCase()
}

export function Avatar({
  name,
  them = false,
  online,
  empty = false,
  tone,
}: {
  name?: string | null
  them?: boolean
  online?: boolean
  empty?: boolean
  /** Group calls: the person's colour (you, them, m3 to m8). */
  tone?: string
}) {
  return (
    <span className={`avatar${them ? ' them' : ''}${empty ? ' empty' : ''}`} data-tone={tone} aria-hidden="true">
      {empty ? '?' : initials(name)}
      {online !== undefined && !empty && <span className={`presence${online ? ' on' : ''}`} />}
    </span>
  )
}
