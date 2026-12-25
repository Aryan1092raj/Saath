import { installCursor } from '../components/Cursor'
import { installCardTilt } from './cardTilt'
import type { FrameLoop } from './frameLoop'
import { installMagnetic } from './magnetic'

/**
 * The mouse-only group: cursor, magnetic buttons and card tilt. Loaded in its
 * own chunk by installFx, so phones and reduced-motion users never download it.
 */
export function installPointerFx(loop: FrameLoop, withCursor: boolean): () => void {
  const html = document.documentElement
  const cursor = withCursor ? installCursor(loop) : null
  const magnet = installMagnetic(loop)
  const tilt = installCardTilt(loop)
  html.classList.add('fx-on')
  return () => {
    cursor?.destroy()
    magnet()
    tilt()
    html.classList.remove('fx-on')
  }
}
