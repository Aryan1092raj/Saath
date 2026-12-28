import { loadUser } from './storage'

/** A shared call memory also holds questions put to you. Show only the ones you can ask. */
export function questionsForOthers(questions: string[]): string[] {
  const me = loadUser()?.name.trim().toLowerCase()
  return me ? questions.filter((q) => !q.trim().toLowerCase().startsWith(`${me},`)) : questions
}
