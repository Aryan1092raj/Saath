import { LANGUAGES, htmlLang, type LangCode } from '../lib/languages'

export function LanguageGrid({
  value,
  onChange,
  label,
}: {
  value: LangCode | null
  onChange: (code: LangCode) => void
  label: string
}) {
  return (
    <div className="lang-grid" role="radiogroup" aria-label={label}>
      {LANGUAGES.map((l, i) => (
        <button
          key={l.code}
          type="button"
          role="radio"
          aria-checked={value === l.code}
          className="lang-btn rise"
          style={{ ['--d' as string]: `${0.03 * i}s` }}
          onClick={() => onChange(l.code)}
        >
          <span className="native" lang={htmlLang(l.code)}>
            {l.native}
          </span>
          {l.code !== 'en-IN' && <span className="english">{l.english}</span>}
        </button>
      ))}
    </div>
  )
}
