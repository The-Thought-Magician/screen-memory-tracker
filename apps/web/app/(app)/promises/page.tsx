import { db } from '../../../server/clients.ts'
import { clock } from '../../../src/clock.ts'
import { listOpen } from '../../../src/promises.ts'
import { EmptyState } from '../../_ui/EmptyState.tsx'
import { drop, finish } from './actions.ts'
import { DropButton } from './drop-button.tsx'

export default async function Promises() {
  const open = await listOpen(db())
  if (open.length === 0) return <EmptyState why="Nothing open." next="New promises show up here." />
  return (
    <section className="group">
      <h2 className="group-title">Open promises</h2>
      <ul className="list">
        {open.map((p) => (
          <li key={p.id}>
            <div className="list-pad">
              <p className="item-title">{p.text}</p>
              {p.unconfirmed && (
                <p className="list-detail">Unconfirmed: no sign of it for 14 days.</p>
              )}
              <p className="list-detail">
                {p.direction === 'i_owe' ? 'I owe' : 'Owed to me'}
                {p.counterparty ? `: ${p.counterparty}` : ''}
                {p.due_text ? `, due ${p.due_text}` : ''}
              </p>
              <blockquote className="quote">{p.quote}</blockquote>
              {p.latest && (
                <p className="list-detail">
                  Latest: {p.latest.kind} by {p.latest.by} at {clock(p.latest.ts, 330)} IST
                </p>
              )}
              <div className="row">
                <form action={finish.bind(null, p.id)}>
                  <button type="submit" className="btn primary">
                    Done
                  </button>
                </form>
                <DropButton action={drop.bind(null, p.id)} text={p.text} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
