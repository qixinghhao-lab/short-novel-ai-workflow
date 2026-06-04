import { describe, expect, it } from 'vitest'
import { lineDiff } from '../src/renderer/src/lib/lineDiff'

describe('lineDiff', () => {
  it('returns all eq for identical input', () => {
    const ops = lineDiff('a\nb\nc', 'a\nb\nc')
    expect(ops.every((o) => o.kind === 'eq')).toBe(true)
    expect(ops.length).toBe(3)
  })

  it('returns adds for pure insertion', () => {
    const ops = lineDiff('', 'x\ny')
    expect(ops).toEqual([
      { kind: 'add', right: 'x' },
      { kind: 'add', right: 'y' }
    ])
  })

  it('returns dels for pure removal', () => {
    const ops = lineDiff('x\ny', '')
    expect(ops).toEqual([
      { kind: 'del', left: 'x' },
      { kind: 'del', left: 'y' }
    ])
  })

  it('handles a mid-string change', () => {
    const ops = lineDiff('a\nb\nc', 'a\nB\nc')
    expect(ops.length).toBe(4) // a=, b-, B+, c=
    expect(ops[0]).toEqual({ kind: 'eq', left: 'a', right: 'a' })
    expect(ops.find((o) => o.kind === 'del')).toEqual({ kind: 'del', left: 'b' })
    expect(ops.find((o) => o.kind === 'add')).toEqual({ kind: 'add', right: 'B' })
    expect(ops[ops.length - 1]).toEqual({ kind: 'eq', left: 'c', right: 'c' })
  })

  it('handles fully empty input', () => {
    expect(lineDiff('', '')).toEqual([])
  })
})
