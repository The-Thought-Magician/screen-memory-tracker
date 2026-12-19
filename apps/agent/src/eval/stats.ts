const Z = 1.96

export function wilson(correct: number, n: number): [number, number] {
  if (n === 0) return [0, 1]
  const p = correct / n
  const z2 = Z * Z
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return [Math.max(0, centre - half), Math.min(1, centre + half)]
}

// Exact two-sided McNemar test on the discordant pairs: `fullOnly` and `b0Only` count questions
// one variant got right and the other got wrong.
export function mcnemar(fullOnly: number, b0Only: number): number {
  const n = fullOnly + b0Only
  if (n === 0) return 1
  const tail = Math.min(fullOnly, b0Only)
  let choose = 1
  let sum = 0
  for (let k = 0; k <= tail; k++) {
    sum += choose
    choose = (choose * (n - k)) / (k + 1)
  }
  return Math.min(1, (2 * sum) / 2 ** n)
}
