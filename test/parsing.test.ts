import { describe, expect, it } from 'vitest'
import {
  OutlineJsonSchema,
  extractJson,
  parseReviewResponse,
  renderTemplate
} from '../src/main/parsing'

describe('extractJson', () => {
  it('parses plain JSON', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 })
  })

  it('strips ```json fences', () => {
    const raw = '```json\n{"a":2}\n```'
    expect(extractJson(raw)).toEqual({ a: 2 })
  })

  it('strips bare ``` fences', () => {
    expect(extractJson('```\n{"a":3}\n```')).toEqual({ a: 3 })
  })

  it('finds inner braces when there is preamble/postamble', () => {
    const raw = '好的，以下是 JSON：\n{"a":4}\n（说明：以上即结果）'
    expect(extractJson(raw)).toEqual({ a: 4 })
  })

  it('throws on truly invalid JSON', () => {
    expect(() => extractJson('not json at all')).toThrow()
  })
})

describe('parseReviewResponse', () => {
  it('parses a passing review', () => {
    const raw = JSON.stringify({
      scores: { plot: 8, dialog: 9 },
      severeIssues: [],
      memoryUpdate: '主角揭示身世',
      passed: true,
      rewriteFocus: ''
    })
    const { review, parseError } = parseReviewResponse(raw)
    expect(parseError).toBeNull()
    expect(review.passed).toBe(true)
    expect(review.scores).toEqual({ plot: 8, dialog: 9 })
    expect(review.memoryUpdate).toBe('主角揭示身世')
  })

  it('returns failed=false with parseError on garbage', () => {
    const { review, parseError } = parseReviewResponse('utterly broken')
    expect(parseError).not.toBeNull()
    expect(review.passed).toBe(false)
    expect(review.severeIssues.length).toBeGreaterThan(0)
  })

  it('treats missing optional fields as empty defaults', () => {
    const { review, parseError } = parseReviewResponse('{"passed": false}')
    expect(parseError).toBeNull()
    expect(review.passed).toBe(false)
    expect(review.scores).toEqual({})
    expect(review.severeIssues).toEqual([])
  })

  it('rejects when passed is missing', () => {
    const { review, parseError } = parseReviewResponse('{"scores":{"a":1}}')
    expect(parseError).not.toBeNull()
    expect(review.passed).toBe(false)
  })
})

describe('OutlineJsonSchema', () => {
  it('accepts well-formed outline with defaults filled in', () => {
    const r = OutlineJsonSchema.safeParse({
      chapters: [{ index: 1, title: '序章' }]
    })
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.chapters[0]!.wordTarget).toBe(1500)
      expect(r.data.chapters[0]!.foreshadow).toEqual([])
    }
  })

  it('rejects empty chapters array', () => {
    expect(OutlineJsonSchema.safeParse({ chapters: [] }).success).toBe(false)
  })

  it('rejects missing chapters', () => {
    expect(OutlineJsonSchema.safeParse({}).success).toBe(false)
  })
})

describe('renderTemplate', () => {
  it('replaces simple vars', () => {
    expect(renderTemplate('Hello {{name}}!', { name: '世界' })).toBe('Hello 世界!')
  })

  it('replaces deps.* vars', () => {
    expect(renderTemplate('{{deps.full_outline}}', { 'deps.full_outline': 'X' })).toBe('X')
  })

  it('treats missing vars as empty string', () => {
    expect(renderTemplate('a={{a}} b={{b}}', { a: '1' })).toBe('a=1 b=')
  })

  it('tolerates whitespace inside braces', () => {
    expect(renderTemplate('{{ name }}', { name: 'Y' })).toBe('Y')
  })
})
