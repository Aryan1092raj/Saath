import { useEffect, useState } from 'react'
import type { Id } from '../lib/api'
import { familyApi } from '../lib/familyApi'

/** What this person calls each member of their family ("Papa"), by user id. Only those they have named. */
export function useFamilyNames(userId: Id): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    let alive = true
    familyApi.family(userId).then(
      (family) => {
        const named = family.flatMap((m) => (m.nickname ? [[String(m.user.id), m.nickname]] : []))
        if (alive && named.length > 0) setNames(Object.fromEntries(named))
      },
      () => undefined, // their own names are fine
    )
    return () => {
      alive = false
    }
  }, [userId])
  return names
}
