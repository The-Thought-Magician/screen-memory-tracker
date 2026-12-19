import type { ReactNode } from 'react'

type Props = { why: string; next?: string | undefined; children?: ReactNode }

export function EmptyState({ why, next, children }: Props) {
  return (
    <div className="empty empty-state">
      <p className="empty-why">{why}</p>
      {next && <p className="empty-next">{next}</p>}
      {children}
    </div>
  )
}
