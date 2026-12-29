export const NAMES: Record<string, string>;
export const TOPICS: Record<string, string>;
export const RETROSPECTIVE: string;
export function annotate<T extends Record<string, unknown>>(
  meta: T,
  watchSet: Set<string>,
): T & { sourceKind: "private"; pointInTimeReady: false; caveats: string[]; topics: string[] };
export function comparisonWarnings(metas: Array<Record<string, unknown>>): string[];
export function topicRequiredCodes(topic: string, items: Array<Record<string, unknown>>): string[];
