import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Every stylesheet, in order: base styles first, so a feature rule wins over a base rule of the same
// weight, and layout.css (every breakpoint) last. Screens that load later must not bring their own,
// which would land after layout.css.
import './styles.css'
import './scenes.css'
import './motion.css'
import './fx.css'
import './site.css'
import './pages.css'
import './landing.css'
import './auth.css'
import './contacts.css'
import './family.css'
import './dost-face.css'
import './dost.css'
import './video.css'
import './share.css'
import './live.css'
import './group.css'
import './call-extras.css'
import './care.css'
import './family-extras.css'
import './jugnu.css'
import './wishes.css'
import './settings.css'
import './easy.css'
import './family-time.css'
import './tour.css'
import './chats.css'
import './assistant.css'
import { App } from './App'
import { loadRest } from './screens/later'
import { ErrorBoundary } from './components/ErrorBoundary'
import { installReveal } from './hooks/useReveal'
import { markViewTransitions } from './hooks/viewTransition'
import { installFx } from './hooks/installFx'
import { isLowEnd } from './three/support'
import './layout.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

// Weak phones get a solid top bar: blurring it again on every redraw is slow.
if (isLowEnd()) document.documentElement.dataset.lite = '1'
installReveal()
markViewTransitions()
// Cursor, magnetic buttons, card tilt, click bursts, scroll progress, back to top.
installFx()

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// The other screens, once the first one is up and before anyone taps.
window.addEventListener('load', () => window.setTimeout(() => void loadRest().catch(() => undefined), 1000))
