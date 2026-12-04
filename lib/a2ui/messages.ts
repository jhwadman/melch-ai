/**
 * lib/a2ui/messages.ts — the A2UI v1.0 messages a visual travels as (ADR 0173).
 *
 * A2UI (a2ui.org) is a declarative UI protocol: the agent sends component
 * descriptions, the client draws them with its own renderer. The engine uses
 * it as an envelope and a capability handshake only. Its basic catalog has no
 * chart, so a visual is one `Chart` component of the engine's own catalog,
 * whose `spec` the client's chart renderer draws; the engine never draws
 * anything and never sends pixels or a URL.
 *
 * Two messages per visual, both display-only: `createSurface` names the
 * surface and the catalog, `updateComponents` puts a root Column on it holding
 * an optional caption (basic `Text`) and the chart. No actions, no data model.
 *
 * The switch is MELCHIZEDEK_A2UI_VISUALS (off unless on|true|1): off, the
 * agent card lists no extension and no artifact is published.
 */

/** The A2UI protocol version these messages are written in. */
export const A2UI_VERSION = '1.0';

/** The A2A extension URI for A2UI v1.0 (the extension specification's own). */
export const A2UI_EXTENSION_URI = 'https://a2ui.org/a2a-extension/a2ui/v1.0';

/** The media type of a data part that carries A2UI messages. */
export const A2UI_MIME_TYPE = 'application/a2ui+json';

/** The engine's catalog: `Chart` (one property, `spec`) beside the basic `Text` and `Column`. An identifier, not a resolvable URL. */
export const VISUALS_CATALOG_ID = 'https://melch.ai/catalogs/visuals/v1';

/** The `message.metadata` key a client declares its renderer under. */
export const A2UI_CAPABILITIES_KEY = 'a2uiRendererCapabilities';

/** The artifact a turn's visuals are published as. */
export const A2UI_ARTIFACT_ID = 'a2ui';

/** The most visuals one turn attaches. */
export const MAX_VISUALS_PER_TURN = 2;

/** One chart an agent attached with `emit_visual`. */
export interface Visual {
  type: 'visual';
  /** The agent that attached it. */
  agent: string;
  /** The chart spec, as the client's renderer reads it. */
  spec: Record<string, unknown>;
  caption?: string;
}

/** Whether the operator turned visuals on. Read per call, so a test or a config change needs no restart of this module. */
export function a2uiVisualsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.MELCHIZEDEK_A2UI_VISUALS ?? '').trim().toLowerCase();
  return value === 'on' || value === 'true' || value === '1';
}

/**
 * Whether the request's message metadata declares a renderer for the
 * engine's catalog: `a2uiRendererCapabilities["1.0"].supportedCatalogIds`
 * holding VISUALS_CATALOG_ID. Any other shape is a client that cannot draw.
 */
export function rendersVisuals(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const capabilities = (metadata as Record<string, unknown>)[A2UI_CAPABILITIES_KEY];
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return false;
  const version = (capabilities as Record<string, unknown>)[A2UI_VERSION];
  if (!version || typeof version !== 'object' || Array.isArray(version)) return false;
  const ids = (version as Record<string, unknown>).supportedCatalogIds;
  // A whole-entry match: the catalog id is an identifier compared for equality, never searched for inside a string.
  return Array.isArray(ids) && ids.some((id) => id === VISUALS_CATALOG_ID);
}

/** The two A2UI messages for the turn's `n`th visual (1-based). */
export function visualMessages(n: number, spec: Record<string, unknown>, caption?: string): Array<Record<string, unknown>> {
  const surfaceId = `visual-${n}`;
  const components: Array<Record<string, unknown>> = [{ id: 'root', component: 'Column', children: caption ? ['caption', 'chart'] : ['chart'] }];
  if (caption) components.push({ id: 'caption', component: 'Text', text: caption });
  components.push({ id: 'chart', component: 'Chart', spec });
  return [
    { version: A2UI_VERSION, createSurface: { surfaceId, catalogId: VISUALS_CATALOG_ID } },
    { version: A2UI_VERSION, updateComponents: { surfaceId, components } },
  ];
}

/** The agent card's extension entry, listed while the switch is on. */
export function a2uiCardExtension(): { uri: string; description: string; required: boolean; params: Record<string, unknown> } {
  return {
    uri: A2UI_EXTENSION_URI,
    description: 'Charts as A2UI v1.0 surfaces',
    required: false,
    params: { supportedCatalogIds: [VISUALS_CATALOG_ID] },
  };
}
