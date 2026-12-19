import { formatLocal } from '@smt/db/time'
import Link from 'next/link'
import { db } from '../../server/clients.ts'
import { clock, isDay, shiftDay } from '../../src/clock.ts'
import { first, type SearchParams } from '../../src/params.ts'
import { covers, loadDay, minutes, today } from '../../src/timeline.ts'
import { EmptyState } from '../_ui/EmptyState.tsx'
import { Thumb } from './thumb.tsx'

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
      <div className="date-row">
        <Link className="btn" href={`/?day=${shiftDay(day, -1)}`} aria-label="Previous day">
          ‹
        </Link>
        <form method="get" action="/" className="date-form">
          <input type="date" name="day" defaultValue={day} aria-label="Day" required />
          <button type="submit" className="btn">
            Go
          </button>
        </form>
        <Link className="btn" href={`/?day=${shiftDay(day, 1)}`} aria-label="Next day">
          ›
        </Link>
      </div>
      {view.items.length === 0 ? (
        <EmptyState
          why="Nothing recorded for this day."
          next="Pick another day, or check that the laptop agent was running."
        />
      ) : (
        <section className="group">
          <h2 className="group-title">{view.source === 'episodes' ? 'Episodes' : 'Cards'}</h2>
          <ol className="list">
            {view.items.map((item) => {
              const span = `${clock(item.start, view.offset)} to ${clock(item.end, view.offset)} ${zone}`
              if (item.kind === 'gap') {
                return (
                  <li key={`gap-${item.start}`} className="gap-row">
                    {item.reason}: {span} ({minutes(item.start, item.end)} min)
                  </li>
                )
              }
              return (
                <li
                  key={item.id}
                  id={item === target ? 'at' : undefined}
                  className={item === target ? 'hit' : undefined}
                >
                  <div className="list-pad">
                    <div className="item-head">
                      <h3 className="item-title">{item.title}</h3>
                      <span className="item-category">{item.category}</span>
                    </div>
                    <time className="list-detail">{span}</time>
                    <p className="item-summary">{item.summary}</p>
                  </div>
                  {item.frame_id && <Thumb frameId={item.frame_id} />}
                </li>
              )
            })}
          </ol>
          <p className="group-note">
            {formatLocal(view.from, view.offset)} to {formatLocal(view.to, view.offset)}
          </p>
        </section>
      )}
    </>
  )
}
