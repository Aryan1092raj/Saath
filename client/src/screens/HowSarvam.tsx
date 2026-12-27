import { SARVAM_PRODUCTS } from './WelcomeLanding'

export function HowSarvam() {
  return (
    <article className="legal sarvam-page">
      <header className="legal-head">
        <h1 className="h1">How Saath uses Sarvam</h1>
        <p className="lede">These services handle speech, translation, voice and other parts of Saath.</p>
      </header>
      <ul className="sarvam-list">
        {SARVAM_PRODUCTS.map((product) => (
          <li key={product.name}>
            <strong>{product.name}</strong>
            <span>{product.role}</span>
          </li>
        ))}
      </ul>
    </article>
  )
}
