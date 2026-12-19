'use client'

import { useCallback, useState, useTransition } from 'react'
import { ConfirmDialog } from '../../../_ui/ConfirmDialog.tsx'

export function RejectButton({ action, text }: { action: () => Promise<void>; text: string }) {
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
        Reject
      </button>
      {asking && (
        <ConfirmDialog
          title="Reject this question?"
          confirmLabel="Reject"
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
