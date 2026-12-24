/**
 * lib/tools/emitVisualTool.ts — `emit_visual`: an agent attaches a chart to
 * its answer as a spec the client draws (ADR 0172).
 *
 * WHY a tool and not text: a chart written into the answer as a fenced block
 * reaches only a client that parses that one convention. A tool call is
 * structure every surface can read, and the numbers arrive as arguments
 * instead of prose to be lifted back out.
 *
 * THE CONTRACT: `{ spec, caption? }`. The tool draws nothing and knows
 * nothing about the request: it checks the spec's shape and answers
 * `{ attached }`. lib/runtime/syndicateTurn.ts collects the attached ones and
 * the A2A executor publishes them as an A2UI artifact, only to a client that
 * declared it can draw them (lib/a2ui/messages.ts). Full validation is the
 * client renderer's; a spec it refuses is dropped there.
 *
 * WHY the declaration is typed and the parse is not: a model fills what the
 * declaration describes. Declared as a value with no type, `spec` reached
 * Gemini as a property with no shape and came back as a stub (`series: [1]`,
 * 2026-12-05). So the declaration carries the chart shapes, rendered from
 * VisualSpecShape, while the parse stays `z.unknown()`: a schema failure
 * returns a plain string, and a plain-string tool result can be relayed as
 * the answer when the model writes nothing after it. Every check is in
 * `execute` and every result is `{ attached, reason? }`, which is never
 * relayed. A point is declared as `{ date, value }`, because Gemini's schema
 * has no tuple; visualSpec turns it into the `[date, value]` pair the catalog
 * carries, and a pair a model wrote directly is kept.
 */

import { z } from 'zod';

import { defineTool } from './toolContract.ts';

/** The registry name. */
export const EMIT_VISUAL = 'emit_visual';

/** The chart types an agent may attach. */
export const VISUAL_TYPES = ['price', 'line', 'bars'] as const;

/** The largest spec a call may send, as serialized JSON. */
export const MAX_VISUAL_SPEC_CHARS = 200_000;

/** The longest caption kept. */
export const MAX_VISUAL_CAPTION_CHARS = 200;

/** What a call returns. */
export interface EmitVisualOutput {
  attached: boolean;
  reason?: string;
}

/**
 * The chart shapes, as the declaration describes them to the model. Never
 * used to parse: the checks are visualSpecProblem's (see the file comment).
 */
export const VisualSpecShape = z.object({
  type: z.enum(VISUAL_TYPES).describe('line: a series over time; bars: a ranking or comparison; price: one stock, where your instructions allow it.'),
  title: z.string().describe('The takeaway, under 80 characters.'),
  unit: z.string().optional().describe('$, % or a word of at most 8 characters. line and bars.'),
  series: z
    .array(
      z.object({
        name: z.string(),
        points: z.array(z.object({ date: z.string().describe('YYYY-MM-DD'), value: z.number() })).describe('In date order.'),
      }),
    )
    .optional()
    .describe('line only: at most 6 series.'),
  items: z
    .array(z.object({ label: z.string().describe('At most 24 characters.'), value: z.number() }))
    .optional()
    .describe('bars only: at most 15 items.'),
  ticker: z.string().optional().describe('price only.'),
  days: z.number().optional().describe('price only: 20 to 750.'),
  refs: z
    .array(z.object({ y: z.number(), label: z.string(), tone: z.enum(['good', 'bad', 'info', 'warn']).optional() }))
    .optional()
    .describe('price only: levels drawn across the chart.'),
});

const { $schema: _dialect, ...SPEC_DECLARATION } = z.toJSONSchema(VisualSpecShape) as Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A point as the catalog carries it: `[date, value]`, from that pair or from `{ date, value }`. */
function catalogPoint(point: unknown): unknown {
  return isRecord(point) && 'date' in point && 'value' in point ? [point.date, point.value] : point;
}

/**
 * The spec a call carries, as an object: the value itself, or the JSON a
 * model wrote it as, with each line point as a `[date, value]` pair.
 * Undefined when it is neither.
 */
export function visualSpec(value: unknown): Record<string, unknown> | undefined {
  let spec = value;
  if (typeof spec === 'string') {
    try {
      spec = JSON.parse(spec);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(spec)) return undefined;
  if (!Array.isArray(spec.series)) return spec;
  return {
    ...spec,
    series: spec.series.map((s) => (isRecord(s) && Array.isArray(s.points) ? { ...s, points: s.points.map(catalogPoint) } : s)),
  };
}

/** The caption a call carries: a non-empty string, cut to the bound. */
export function visualCaption(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const caption = value.trim().slice(0, MAX_VISUAL_CAPTION_CHARS);
  return caption || undefined;
}

const isNumber = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const isPair = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && isNumber(p[1]);

/** Why a spec is refused, or undefined when it is accepted. The client renderer still has the last word. */
export function visualSpecProblem(spec: Record<string, unknown> | undefined): string | undefined {
  if (!spec) return 'spec must be a JSON object';
  if (!(VISUAL_TYPES as readonly unknown[]).includes(spec.type)) return 'spec.type must be price, line or bars';
  if (JSON.stringify(spec).length > MAX_VISUAL_SPEC_CHARS) return 'spec is too large';
  if (spec.type === 'line') {
    const series = spec.series;
    if (!Array.isArray(series) || !series.length) return 'a line spec needs series';
    for (const s of series) {
      if (!isRecord(s) || !Array.isArray(s.points) || !s.points.length) return 'each series needs a name and points';
      if (!s.points.every(isPair)) return 'each point needs a YYYY-MM-DD date and a number value';
    }
  }
  if (spec.type === 'bars') {
    const items = spec.items;
    if (!Array.isArray(items) || !items.length) return 'a bars spec needs items';
    if (!items.every((i) => isRecord(i) && typeof i.label === 'string' && isNumber(i.value))) return 'each item needs a label and a number value';
  }
  if (spec.type === 'price' && (typeof spec.ticker !== 'string' || !spec.ticker.trim())) return 'a price spec needs a ticker';
  return undefined;
}

export const emitVisualTool = defineTool({
  name: EMIT_VISUAL,
  description:
    'Attach one chart to your answer. The surface draws it, or ignores it if it cannot, so your prose must be complete without it. '
    + 'spec is one object: type line takes title, unit and series (each a name and points of date and value); '
    + 'type bars takes title, unit and items (each a label and value); '
    + 'type price, only where your instructions say the surface supports it, takes ticker, days, title and optional refs. '
    + 'Plot only numbers a tool returned this turn. A refused spec says why; fix it and call again, or answer without the chart.',
  schema: z.object({
    // Parsed as any value, declared as the chart shapes (see the file comment).
    spec: z.unknown().optional().meta({ ...SPEC_DECLARATION, description: 'Required. The chart.' }),
    caption: z.unknown().optional().meta({ type: 'string', description: 'One short line shown with the chart, at most 200 characters.' }),
  }),
  // The result is three short fields; the shared cap has nothing to cut.
  maxResultChars: 0,
  async execute({ spec }): Promise<EmitVisualOutput> {
    const reason = visualSpecProblem(visualSpec(spec));
    return reason ? { attached: false, reason } : { attached: true };
  },
});
