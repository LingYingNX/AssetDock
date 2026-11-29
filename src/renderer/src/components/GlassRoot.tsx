import LiquidGlass from 'liquid-glass-react'
import App from '../App'

const STILL = { x: 0, y: 0 }

export function GlassRoot(): React.JSX.Element {
  return (
    <div className="glass-root">
      <LiquidGlass
        className="app-glass"
        padding="0"
        cornerRadius={6}
        displacementScale={100}
        blurAmount={0.25}
        saturation={150}
        aberrationIntensity={2}
        elasticity={0}
        overLight
        globalMousePos={STILL}
        mouseOffset={STILL}
      >
        <App />
      </LiquidGlass>
    </div>
  )
}
