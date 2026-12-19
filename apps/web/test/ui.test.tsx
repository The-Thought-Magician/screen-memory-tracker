import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BottomSheet } from '../app/_ui/BottomSheet.tsx'
import { ConfirmDialog } from '../app/_ui/ConfirmDialog.tsx'
import { EmptyState } from '../app/_ui/EmptyState.tsx'
import { TabBar } from '../app/_ui/TabBar.tsx'
import { TopBar } from '../app/_ui/TopBar.tsx'
import { WaitingBanner } from '../app/_ui/WaitingBanner.tsx'
import { RejectButton } from '../app/(app)/metrics/tests/reject-button.tsx'

describe('TabBar', () => {
  it('lists four links and marks only the current one', () => {
    const out = renderToStaticMarkup(<TabBar current="ask" />)
    expect(out.match(/<a /g)).toHaveLength(4)
    expect(out.match(/aria-current="page"/g)).toHaveLength(1)
    expect(out).toMatch(/aria-current="page"[^>]*>.*?Ask/)
    expect(out).toContain('<svg')
  })
})

describe('TopBar', () => {
  it('shows the title and the laptop state', () => {
    expect(renderToStaticMarkup(<TopBar title="Metrics" online />)).toContain('state-online')
    const out = renderToStaticMarkup(<TopBar title="Metrics" online={false} />)
    expect(out).toContain('Laptop offline')
    expect(out).toContain('state-offline')
    expect(out).toContain('action="/api/auth/logout"')
  })
})

describe('EmptyState and WaitingBanner', () => {
  it('says why, then what next', () => {
    const out = renderToStaticMarkup(<EmptyState why="Nothing open." next="Check later." />)
    expect(out).toContain('Nothing open.')
    expect(out).toContain('Check later.')
  })

  it('announces the waiting text', () => {
    expect(renderToStaticMarkup(<WaitingBanner text="Laptop offline" />)).toContain('role="alert"')
  })
})

describe('dialogs', () => {
  it('names the sheet by its title', () => {
    const out = renderToStaticMarkup(
      <BottomSheet title="Screenshot" onClose={() => {}}>
        x
      </BottomSheet>,
    )
    expect(out).toContain('role="dialog"')
    expect(out).toContain('aria-modal="true"')
    expect(out).toContain('Screenshot')
  })

  it('offers cancel and the confirm action', () => {
    const out = renderToStaticMarkup(
      <ConfirmDialog title="Drop?" confirmLabel="Drop" onConfirm={() => {}} onCancel={() => {}}>
        Send the report
      </ConfirmDialog>,
    )
    expect(out).toContain('role="alertdialog"')
    expect(out).toContain('Cancel')
    expect(out).toContain('Send the report')
  })
})

describe('RejectButton', () => {
  it('shows a danger button and keeps the dialog closed until it is pressed', () => {
    const out = renderToStaticMarkup(<RejectButton action={async () => {}} text="Which page?" />)
    expect(out).toContain('btn text danger')
    expect(out).toContain('Reject')
    expect(out).not.toContain('alertdialog')
  })
})
