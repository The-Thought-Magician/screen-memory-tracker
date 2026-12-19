import Link from 'next/link'
import { db } from '../../../server/clients.ts'
import { isDay, shiftDay } from '../../../src/clock.ts'
import { hours, loadMetrics } from '../../../src/metrics.ts'
import { first, type SearchParams } from '../../../src/params.ts'
import { presetHref, presetOf } from '../../../src/range.ts'
import { today } from '../../../src/timeline.ts'
import { EmptyState } from '../../_ui/EmptyState.tsx'
import { Bars } from './bars.tsx'

const DEFAULT_SPAN_DAYS = 6

const PRESETS = [
  ['today', 'Today'],
  ['week', '7 days'],
  ['month', '30 days'],
] as const

const minutes = (min: number | null) => (min === null ? 'none yet' : hours(min))

export default async function Metrics({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const end = today(new Date())
  const askedTo = first(params.to)
  const askedFrom = first(params.from)
  const to = askedTo && isDay(askedTo) ? askedTo : end
  const from = askedFrom && isDay(askedFrom) ? askedFrom : shiftDay(to, -DEFAULT_SPAN_DAYS)
  const preset = presetOf(from, to, end)
  const m = await loadMetrics(db(), from, to).catch((err: unknown) => {
    if (err instanceof RangeError) return null
    throw err
  })

  return (
    <>
      <nav className="segmented" aria-label="Range">
        {PRESETS.map(([name, label]) => (
          <Link
            key={name}
            className="btn"
            href={presetHref(name, end)}
            aria-current={preset === name ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
        <Link
          className="btn"
          href={`/metrics?from=${from}&to=${to}`}
          aria-current={preset === 'custom' ? 'page' : undefined}
        >
          Custom
        </Link>
      </nav>
      <div className="row">
        <Link className="btn" href="/metrics/tests">
          Test set
        </Link>
      </div>
      {m === null && (
        <EmptyState
          why="That range is not valid."
          next="Pick a range of at most 92 days, start first."
        />
      )}
      {m && (
        <>
          <section className="group">
            <h2 className="group-title">Totals</h2>
            <ul className="list">
              <li>
                <div className="list-row">
                  <span className="list-label">Active</span>
                  <span className="list-value">{hours(m.totals.active_min)}</span>
                </div>
              </li>
              <li>
                <div className="list-row">
                  <span className="list-label">Focus</span>
                  <span className="list-value">{hours(m.totals.focus_min)}</span>
                </div>
              </li>
              <li>
                <div className="list-row">
                  <span className="list-label">Context switches</span>
                  <span className="list-value">{m.totals.switches}</span>
                </div>
              </li>
              <li>
                <div className="list-row">
                  <span className="list-label">Meetings</span>
                  <span className="list-value">{minutes(m.totals.meeting_min)}</span>
                </div>
              </li>
              <li>
                <div className="list-row">
                  <span className="list-label">Longest focus block</span>
                  <span className="list-value">{minutes(m.totals.longest_focus_min)}</span>
                </div>
              </li>
              <li>
                <div className="list-row">
                  <span className="list-label">Unknown time</span>
                  <span className="list-value">{minutes(m.totals.unknown_min)}</span>
                </div>
              </li>
            </ul>
            <p className="group-note">
              Meetings, longest focus block and unknown time come from the daily summaries,{' '}
              {m.summarised_days} of {m.days.length} days in this range.
            </p>
          </section>
          <section className="group">
            <h2 className="group-title">Minutes per day</h2>
            <div className="list">
              <div className="list-pad">
                <Bars
                  label="Active and focus minutes per day"
                  rows={m.days.map((d) => ({
                    label: d.day.slice(5),
                    value: d.active_min,
                    inner: d.focus_min,
                  }))}
                />
              </div>
            </div>
            <p className="group-note">Grey bar: active minutes. Blue bar: focus minutes.</p>
          </section>
          <section className="group">
            <h2 className="group-title">Top apps</h2>
            <div className="list">
              <div className="list-pad">
                <Bars
                  label="Top apps by active minutes"
                  rows={m.apps.map((a) => ({ label: a.app, value: a.active_min }))}
                />
              </div>
            </div>
          </section>
        </>
      )}
      <form method="get" action="/metrics" className="group">
        <h2 className="group-title">Custom range</h2>
        <div className="list">
          <label className="list-row">
            <span className="list-label">From</span>
            <input type="date" name="from" defaultValue={from} required />
          </label>
          <label className="list-row">
            <span className="list-label">To</span>
            <input type="date" name="to" defaultValue={to} required />
          </label>
        </div>
        <button type="submit" className="btn">
          Show
        </button>
      </form>
    </>
  )
}
