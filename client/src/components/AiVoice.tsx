/** Marks cloned audio as an AI voice. Only Sarvam's cloned voices carry the watermark, so others show nothing. */
export function AiVoice({ voice, full = false }: { voice: string | null | undefined; full?: boolean }) {
  if (voice !== 'cloned') return null
  if (full) return <>AI voice, watermarked by Sarvam</>
  return (
    <span className="ai-voice" title="AI voice, watermarked by Sarvam">
      AI voice<span className="sr-only">, watermarked by Sarvam</span>
    </span>
  )
}
