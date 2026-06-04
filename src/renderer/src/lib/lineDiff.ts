// Line-level diff via LCS (longest common subsequence). No external deps.
// Output is a flat list of ops where each op corresponds to one line of either
// side, suitable for rendering a unified two-column view.

export type DiffOp =
  | { kind: 'eq'; left: string; right: string }
  | { kind: 'del'; left: string }
  | { kind: 'add'; right: string }

/**
 * Diff two strings line-by-line. Empty inputs yield an empty op list.
 *
 * Time/space O(m*n) — fine for typical chapter-length text. If perf becomes a
 * concern (>~10k lines), consider Patience or Myers diff.
 */
export function lineDiff(a: string, b: string): DiffOp[] {
  const A = a.length === 0 ? [] : a.split('\n')
  const B = b.length === 0 ? [] : b.split('\n')
  const m = A.length
  const n = B.length

  // dp[i][j] = LCS length for A[i..] and B[j..]
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (A[i] === B[j]) dp[i]![j] = dp[i + 1]![j + 1]! + 1
      else dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }

  const ops: DiffOp[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (A[i] === B[j]) {
      ops.push({ kind: 'eq', left: A[i]!, right: B[j]! })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ kind: 'del', left: A[i]! })
      i++
    } else {
      ops.push({ kind: 'add', right: B[j]! })
      j++
    }
  }
  while (i < m) {
    ops.push({ kind: 'del', left: A[i++]! })
  }
  while (j < n) {
    ops.push({ kind: 'add', right: B[j++]! })
  }
  return ops
}
