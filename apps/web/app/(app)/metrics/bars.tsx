import styles from './metrics.module.css'

type Row = { label: string; value: number; inner?: number }

const LABEL_W = 150
const BAR_W = 360
const ROW_H = 24
const BAR_H = 14
const VALUE_W = 60

export function Bars({ rows, label }: { rows: Row[]; label: string }) {
  if (rows.length === 0) return <p className={styles.note}>No data in this range.</p>
  const max = Math.max(1, ...rows.map((r) => r.value))
  const width = LABEL_W + BAR_W + VALUE_W
  return (
    <svg
      className={styles.chart}
      viewBox={`0 0 ${width} ${rows.length * ROW_H}`}
      role="img"
      aria-label={label}
    >
      {rows.map((r, i) => {
        const y = i * ROW_H
        return (
          <g key={r.label}>
            <text x={LABEL_W - 8} y={y + 15} textAnchor="end" className={styles.text}>
              {r.label.length > 22 ? `${r.label.slice(0, 21)}...` : r.label}
            </text>
            <rect
              x={LABEL_W}
              y={y + 5}
              width={(r.value / max) * BAR_W}
              height={BAR_H}
              className={styles.outer}
            />
            {r.inner !== undefined && (
              <rect
                x={LABEL_W}
                y={y + 5}
                width={(r.inner / max) * BAR_W}
                height={BAR_H}
                className={styles.inner}
              />
            )}
            <text x={LABEL_W + (r.value / max) * BAR_W + 6} y={y + 16} className={styles.text}>
              {r.value}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
