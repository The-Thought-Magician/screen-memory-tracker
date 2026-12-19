import { formatLocal } from '@smt/db/time'
import Link from 'next/link'
import { db } from '../../../../server/clients.ts'
import { latestReport, listDrafts, percent } from '../../../../src/evals.ts'
import { DEFAULT_OFFSET_MIN } from '../../../../src/timeline.ts'
import { EmptyState } from '../../../_ui/EmptyState.tsx'
import { accept, reject } from './actions.ts'
import { RejectButton } from './reject-button.tsx'

export default async function TestSet() {
  const [report, drafts] = await Promise.all([latestReport(db()), listDrafts(db())])

  return (
    <>
      <div className="row">
        <Link className="btn" href="/metrics">
          ‹ Metrics
        </Link>
      </div>
      <section className="group">
        <h2 className="group-title">Latest report</h2>
        {report === null ? (
          <EmptyState
            why="No report yet."
            next="Run smt eval report on the laptop after an eval run."
          />
        ) : (
          <>
            <ul className="list">
              {report.variants.map((v) => (
                <li key={v.name}>
                  <div className="list-row">
                    <span className="list-label">{v.name}</span>
                    <span className="list-value">
                      {v.correct} of {v.n} ({percent(v.accuracy)})
                    </span>
                  </div>
                </li>
              ))}
              <li>
                <div className="list-row">
                  <span className="list-label">Win rule</span>
                  <span className="list-value">{report.pass ? 'Passes' : 'Fails'}</span>
                </div>
              </li>
              {report.checks.map((c) => (
                <li key={c.name}>
                  <div className="list-pad">
                    <p className="item-title">
                      {c.name}: {c.pass ? 'ok' : 'fails'}
                    </p>
                    <p className="list-detail">{c.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="group-note">
              Run {report.run_id}, {formatLocal(report.generated_at, DEFAULT_OFFSET_MIN)}.
            </p>
          </>
        )}
      </section>
      {drafts.length === 0 ? (
        <EmptyState
          why="No drafted questions to review."
          next="Claude drafts new ones each week from the last 7 days."
        />
      ) : (
        <section className="group">
          <h2 className="group-title">Drafted questions</h2>
          <ul className="list">
            {drafts.map((d) => (
              <li key={d.id}>
                <div className="list-pad">
                  <p className="item-title">{d.text}</p>
                  <p className="list-detail">
                    Asked as of {formatLocal(d.asked_at, DEFAULT_OFFSET_MIN)}
                  </p>
                  {d.answer && <blockquote className="quote">{d.answer}</blockquote>}
                  <p className="list-detail">Evidence: {d.evidence.join(', ')}</p>
                  <div className="row">
                    <form action={accept.bind(null, d.id)}>
                      <button type="submit" className="btn primary">
                        Accept
                      </button>
                    </form>
                    <RejectButton action={reject.bind(null, d.id)} text={d.text} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
