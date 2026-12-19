'use client'

import { useCallback, useState, useTransition } from 'react'
import { ConfirmDialog } from '../../_ui/ConfirmDialog.tsx'

export function DropButton({ action, text }: { action: () => Promise<void>; text: string }) {
  const [asking, setAsking] = useState(false)
  const [pending, start] = useTransition()
  const cancel = useCallback(() => setAsking(false), [])

  return (
    <>
      <button
        type="button"
        className="btn text danger"
        disabled={pending}
        onClick={() => setAsking(true)}
      >
        Drop
      </button>
      {asking && (
        <ConfirmDialog
          title="Drop this promise?"
          confirmLabel="Drop"
          onCancel={cancel}
          onConfirm={() => {
            setAsking(false)
            start(action)
          }}
        >
          {text}
        </ConfirmDialog>
      )}
    </>
  )
}
