import { db } from '../../../server/clients.ts'
import { clock } from '../../../src/clock.ts'
import { listOpen } from '../../../src/promises.ts'
import { drop, finish } from './actions.ts'
import styles from './promises.module.css'

export default async function Promises() {
  const open = await listOpen(db())
  return (
    <>
      <h1>Open promises</h1>
      {open.length === 0 && <p className={styles.note}>Nothing open.</p>}
      <ul className={styles.list}>
        {open.map((p) => (
          <li key={p.id} className={styles.item}>
            <p className={styles.text}>{p.text}</p>
            <p className={styles.note}>
              {p.direction === 'i_owe' ? 'I owe' : 'Owed to me'}
              {p.counterparty ? `: ${p.counterparty}` : ''}
              {p.due_text ? `, due ${p.due_text}` : ''}
            </p>
            <blockquote className={styles.quote}>{p.quote}</blockquote>
            {p.latest && (
              <p className={styles.note}>
                Latest: {p.latest.kind} by {p.latest.by} at {clock(p.latest.ts, 330)} IST
              </p>
            )}
            <div className={styles.actions}>
              <form action={finish.bind(null, p.id)}>
                <button type="submit">Done</button>
              </form>
              <form action={drop.bind(null, p.id)}>
                <button type="submit" className={styles.secondary}>
                  Drop
                </button>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}
