import { formatLocal } from '@smt/db/time'
import Link from 'next/link'
import { db } from '../../server/clients.ts'
import { clock, isDay, shiftDay } from '../../src/clock.ts'
import { first, type SearchParams } from '../../src/params.ts'
import { covers, loadDay, minutes, today } from '../../src/timeline.ts'
import { Thumb } from './thumb.tsx'
import styles from './timeline.module.css'

export default async function Timeline({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const asked = first(params.day)
  const day = asked && isDay(asked) ? asked : today(new Date())
  const at = first(params.at)
  const view = await loadDay(db(), day)
  const zone = formatLocal(view.from, view.offset).split(' ').at(-1)
  const target = at ? view.items.find((i) => i.kind !== 'gap' && covers(i, at)) : undefined

  return (
    <>
      <h1>{day}</h1>
      <div className={styles.picker}>
        <Link href={`/?day=${shiftDay(day, -1)}`}>Previous day</Link>
        <form method="get" action="/">
          <input type="date" name="day" defaultValue={day} required />
          <button type="submit">Go</button>
        </form>
        <Link href={`/?day=${shiftDay(day, 1)}`}>Next day</Link>
      </div>
      <p className={styles.range}>
        {formatLocal(view.from, view.offset)} to {formatLocal(view.to, view.offset)}
        {view.source === 'episodes' ? ' (episodes)' : ' (cards)'}
      </p>
      {view.items.length === 0 && <p className={styles.empty}>Nothing recorded for this day.</p>}
      <ol className={styles.list}>
        {view.items.map((item) => {
          const span = `${clock(item.start, view.offset)} to ${clock(item.end, view.offset)} ${zone}`
          if (item.kind === 'gap') {
            return (
              <li key={`gap-${item.start}`} className={styles.gap}>
                {item.reason}: {span} ({minutes(item.start, item.end)} min)
              </li>
            )
          }
          const hit = item === target
          return (
            <li
              key={item.id}
              id={hit ? 'at' : undefined}
              className={hit ? `${styles.card} ${styles.hit}` : styles.card}
            >
              <div className={styles.head}>
                <h2>{item.title}</h2>
                <span className={styles.category}>{item.category}</span>
              </div>
              <time className={styles.time}>{span}</time>
              <p>{item.summary}</p>
              {item.frame_id && <Thumb frameId={item.frame_id} />}
            </li>
          )
        })}
      </ol>
    </>
  )
}
