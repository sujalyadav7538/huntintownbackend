export const DAY_MS = 24 * 60 * 60 * 1000;

// A post should not outlive the timeline its author picked.
const TIMELINE_LIMITS = [
  [/^\s*(today|asap|immediately)/i, 1],
  [/^\s*tomorrow/i, 2],
  [/^\s*within 3 days/i, 3],
  [/^\s*this week/i, 7],
  [/^\s*next week/i, 14],
];

export const maxExpiryDays = (timeline = "") =>
  TIMELINE_LIMITS.find(([pattern]) => pattern.test(timeline))?.[1] ?? 30;

export const expiryFrom = (days, now = Date.now()) => new Date(now + days * DAY_MS);