type Row = { label: string; value: number; inner?: number }

const LABEL_W = 84
const BAR_W = 190
const ROW_H = 28
const BAR_H = 14
const VALUE_W = 46
const LABEL_MAX = 12

export function Bars({ rows, label }: { rows: Row[]; label: string }) {
  if (rows.length === 0) return <p className="hint">No data in this range.</p>
  const max = Math.max(1, ...rows.map((r) => r.value))
  const width = LABEL_W + BAR_W + VALUE_W
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${width} ${rows.length * ROW_H}`}
      role="img"
      aria-label={label}
    >
      {rows.map((r, i) => {
        const y = i * ROW_H
        return (
          <g key={r.label}>
            <text x={LABEL_W - 8} y={y + 18} textAnchor="end" className="chart-text">
              {r.label.length > LABEL_MAX ? `${r.label.slice(0, LABEL_MAX - 1)}…` : r.label}
            </text>
            <rect
              x={LABEL_W}
              y={y + 6}
              width={(r.value / max) * BAR_W}
              height={BAR_H}
              rx={3}
              className={r.inner === undefined ? 'bar' : 'bar-total'}
            />
            {r.inner !== undefined && (
              <rect
                x={LABEL_W}
                y={y + 6}
                width={(r.inner / max) * BAR_W}
                height={BAR_H}
                rx={3}
                className="bar"
              />
            )}
            <text x={LABEL_W + (r.value / max) * BAR_W + 6} y={y + 18} className="chart-text">
              {r.value}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
