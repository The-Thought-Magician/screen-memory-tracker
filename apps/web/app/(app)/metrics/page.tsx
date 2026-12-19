import { db } from '../../../server/clients.ts'
import { isDay, shiftDay } from '../../../src/clock.ts'
import { loadMetrics } from '../../../src/metrics.ts'
import { first, type SearchParams } from '../../../src/params.ts'
import { today } from '../../../src/timeline.ts'
import { Bars } from './bars.tsx'
import styles from './metrics.module.css'

const DEFAULT_SPAN_DAYS = 6

function hours(min: number): string {
  return `${Math.floor(min / 60)} h ${min % 60} min`
}

export default async function Metrics({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const end = today(new Date())
  const askedTo = first(params.to)
  const askedFrom = first(params.from)
  const to = askedTo && isDay(askedTo) ? askedTo : end
  const from = askedFrom && isDay(askedFrom) ? askedFrom : shiftDay(to, -DEFAULT_SPAN_DAYS)
  const m = await loadMetrics(db(), from, to).catch((err: unknown) => {
    if (err instanceof RangeError) return null
    throw err
  })

  return (
    <>
      <h1>Metrics</h1>
      <form method="get" action="/metrics" className={styles.form}>
        <label>
          From <input type="date" name="from" defaultValue={from} required />
        </label>
        <label>
          To <input type="date" name="to" defaultValue={to} required />
        </label>
        <button type="submit">Show</button>
      </form>
      {m === null && <p className={styles.note}>Pick a range of at most 92 days, start first.</p>}
      {m && (
        <>
          <dl className={styles.totals}>
            <div>
              <dt>Active</dt>
              <dd>{hours(m.totals.active_min)}</dd>
            </div>
            <div>
              <dt>Focus</dt>
              <dd>{hours(m.totals.focus_min)}</dd>
            </div>
            <div>
              <dt>Context switches</dt>
              <dd>{m.totals.switches}</dd>
            </div>
          </dl>
          <h2>Minutes per day</h2>
          <p className={styles.note}>Light bar: active minutes. Dark bar: focus minutes.</p>
          <Bars
            label="Active and focus minutes per day"
            rows={m.days.map((d) => ({
              label: d.day.slice(5),
              value: d.active_min,
              inner: d.focus_min,
            }))}
          />
          <h2>Top apps</h2>
          <Bars
            label="Top apps by active minutes"
            rows={m.apps.map((a) => ({ label: a.app, value: a.active_min }))}
          />
        </>
      )}
    </>
  )
}
