// Pure parsing helpers shared by chapter & node IPC handlers.
// Kept in its own module (no electron / db imports) so vitest can import it.
import { z } from 'zod'

// ---------------------------------------------------------------------------
// JSON extraction (strip ```json fences, find inner braces)
// ---------------------------------------------------------------------------

/** Strip ```json fences if the model added them anyway, then JSON.parse. */
export function extractJson(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  const body = fenced ? fenced[1]! : trimmed
  // Try to find the first { ... } block as a fallback.
  const firstBrace = body.indexOf('{')
  const lastBrace = body.lastIndexOf('}')
  const jsonText =
    firstBrace >= 0 && lastBrace > firstBrace ? body.slice(firstBrace, lastBrace + 1) : body
  return JSON.parse(jsonText)
}

// ---------------------------------------------------------------------------
// Outline JSON schema (node 10 — full_outline)
// ---------------------------------------------------------------------------

export const ChapterJsonSchema = z.object({
  index: z.number().int().positive(),
  title: z.string().min(1),
  wordTarget: z.number().int().positive().optional().default(1500),
  purpose: z.string().optional().default(''),
  povCharacter: z.string().optional().default(''),
  openingHook: z.string().optional().default(''),
  endingBeat: z.string().optional().default(''),
  involvedCharacters: z.array(z.string()).optional().default([]),
  foreshadow: z.array(z.string()).optional().default([]),
  callbacks: z.array(z.string()).optional().default([]),
  bannedInChapter: z.array(z.string()).optional().default([])
})

export const OutlineJsonSchema = z.object({
  chapters: z.array(ChapterJsonSchema).min(1)
})

// ---------------------------------------------------------------------------
// Review JSON schema (chapter_review)
// ---------------------------------------------------------------------------

export const ReviewJsonSchema = z.object({
  scores: z.record(z.string(), z.number()).optional().default({}),
  dialogueRatioPct: z.number().optional().default(0),
  severeIssues: z.array(z.string()).optional().default([]),
  memoryUpdate: z.string().optional().default(''),
  passed: z.boolean(),
  rewriteFocus: z.string().optional().default('')
})

export interface ParsedReview {
  scores: Record<string, number>
  dialogueRatioPct: number
  severeIssues: string[]
  memoryUpdate: string
  passed: boolean
  rewriteFocus: string
}

export function parseReviewResponse(raw: string): {
  review: ParsedReview
  parseError: string | null
} {
  try {
    const obj = extractJson(raw)
    const validated = ReviewJsonSchema.parse(obj)
    return {
      review: {
        scores: validated.scores,
        dialogueRatioPct: validated.dialogueRatioPct,
        severeIssues: validated.severeIssues,
        memoryUpdate: validated.memoryUpdate,
        passed: validated.passed,
        rewriteFocus: validated.rewriteFocus
      },
      parseError: null
    }
  } catch (e) {
    // Treat as not-passed; surface parse error so user can act.
    return {
      review: {
        scores: {},
        dialogueRatioPct: 0,
        severeIssues: [`审查响应解析失败：${(e as Error).message}`],
        memoryUpdate: '',
        passed: false,
        rewriteFocus: '请检查审查节点的 prompt，或让模型严格输出 JSON。'
      },
      parseError: (e as Error).message
    }
  }
}

// ---------------------------------------------------------------------------
// Mustache-lite renderer ({{var}} and {{deps.x}} only — no escaping, no logic)
// ---------------------------------------------------------------------------

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => vars[key] ?? '')
}
