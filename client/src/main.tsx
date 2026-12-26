import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Base styles first: the screens' own stylesheets (imported through App) must come after them,
// so a feature rule wins over a base rule of the same weight. layout.css holds every breakpoint
// and loads last.
import './styles.css'
import './scenes.css'
import './motion.css'
import './fx.css'
import './site.css'
import { App } from './App'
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
