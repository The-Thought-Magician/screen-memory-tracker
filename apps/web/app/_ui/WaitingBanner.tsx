import type { ReactNode } from 'react'

export function WaitingBanner({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="waiting-banner" role="alert">
      <p className="waiting-text">{text}</p>
      {children}
    </div>
  )
}
