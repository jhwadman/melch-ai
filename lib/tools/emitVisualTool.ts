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
 * WHY the schema is permissive and the result an object: a schema failure
 * returns a plain string, and a plain-string tool result can be relayed as the
 * answer when the model writes nothing after it. Every check is in `execute`
 * and every result is `{ attached, reason? }`, which is never relayed.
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
 * The spec a call carries, as an object: the value itself, or the JSON a
 * model wrote it as. Undefined when it is neither.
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
  return spec && typeof spec === 'object' && !Array.isArray(spec) ? (spec as Record<string, unknown>) : undefined;
}

/** The caption a call carries: a non-empty string, cut to the bound. */
export function visualCaption(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const caption = value.trim().slice(0, MAX_VISUAL_CAPTION_CHARS);
  return caption || undefined;
}

/** Why a spec is refused, or undefined when it is accepted. */
export function visualSpecProblem(spec: Record<string, unknown> | undefined): string | undefined {
  if (!spec) return 'spec must be a JSON object';
  if (!(VISUAL_TYPES as readonly unknown[]).includes(spec.type)) return 'spec.type must be price, line or bars';
  if (JSON.stringify(spec).length > MAX_VISUAL_SPEC_CHARS) return 'spec is too large';
  return undefined;
}

export const emitVisualTool = defineTool({
  name: EMIT_VISUAL,
  description:
    'Attach one chart to your answer. The surface draws it, or ignores it if it cannot, so your prose must be complete without it. '
    + 'spec is one JSON object. '
    + 'type line: title (under 80 characters), unit ($, % or a word of at most 8 characters), series (at most 6) of name and points, each point a two-item list of a YYYY-MM-DD date and a number. '
    + 'type bars: title, unit, items (at most 15) of label (at most 24 characters) and value. '
    + 'type price, only where your instructions say the surface supports it: ticker, days 20-750, title, optional refs of y, label and tone good, bad, info or warn. '
    + 'Plot only numbers a tool returned this turn.',
  schema: z.object({
    // Optional to the schema only, so a call without it gets the tool's own structured refusal instead of the schema's string.
    spec: z.unknown().optional().describe('Required. The chart as one JSON object with a type of line, bars or price.'),
    caption: z.unknown().optional().describe('One short line shown with the chart, at most 200 characters.'),
  }),
  // The result is three short fields; the shared cap has nothing to cut.
  maxResultChars: 0,
  async execute({ spec }): Promise<EmitVisualOutput> {
    const reason = visualSpecProblem(visualSpec(spec));
    return reason ? { attached: false, reason } : { attached: true };
  },
});
