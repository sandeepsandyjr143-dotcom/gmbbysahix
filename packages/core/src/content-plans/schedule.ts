import { localParts } from "../time/format";
import { wallToUtc } from "../time/wall";

/**
 * Pure scheduling and duplicate-detection rules for daily content plans. No database, no clock: `now`
 * is always passed in, so the tests pin every case (time zones, day-of-week, lead window, repeats).
 */

export type PlanTiming = {
  daysOfWeek: number[];
  /** HH:MM local. */
  publishTime: string;
  timeZone: string;
  leadDays: number;
};

/** Drafts are not written for a send time closer than this: an approver needs a chance to read it. */
export const MIN_LEAD_MINUTES = 30;

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDate = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** The instant `date` (YYYY-MM-DD) at `publishTime` in `timeZone`. */
export function publishInstant(date: string, publishTime: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = publishTime.split(":").map(Number) as [number, number];
  return wallToUtc(y, m, d, hh, mm, timeZone);
}

/** 0 = Sunday for a calendar date (the weekday does not depend on the zone once the date is fixed). */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return isoDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Today's local date in `timeZone`. */
export function localToday(now: Date, timeZone: string): string {
  const p = localParts(now, timeZone);
  return isoDate(p.year, p.month, p.day);
}

/**
 * The local dates a sweep at `now` should have drafts for: today .. today + leadDays, posting days only,
 * whose send time is still at least MIN_LEAD_MINUTES away. A missed day is never back-filled.
 */
export function dueDates(plan: PlanTiming, now: Date): { date: string; publishAt: Date }[] {
  const today = localToday(now, plan.timeZone);
  const out: { date: string; publishAt: Date }[] = [];
  for (let i = 0; i <= plan.leadDays; i++) {
    const date = addDays(today, i);
    if (!plan.daysOfWeek.includes(weekdayOf(date))) continue;
    const publishAt = publishInstant(date, plan.publishTime, plan.timeZone);
    if (publishAt.getTime() - now.getTime() < MIN_LEAD_MINUTES * 60_000) continue;
    out.push({ date, publishAt });
  }
  return out;
}

/**
 * The topic for one draft: the plan's topics in rotation, skipping any used in the history window when an
 * unused one exists. No topics: null (the AI chooses from the services and occasions).
 */
export function pickTopic(topics: string[], recentTopics: string[], date: string): string | null {
  const clean = [...new Set(topics.map((t) => t.trim()).filter(Boolean))];
  if (clean.length === 0) return null;
  const recent = new Set(recentTopics.map((t) => t.trim().toLowerCase()));
  const dayNumber = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  const start = ((dayNumber % clean.length) + clean.length) % clean.length;
  for (let i = 0; i < clean.length; i++) {
    const t = clean[(start + i) % clean.length]!;
    if (!recent.has(t.toLowerCase())) return t;
  }
  // Every topic was used recently: the least recently used one (last in recentTopics order is newest).
  const order = recentTopics.map((t) => t.trim().toLowerCase());
  return [...clean].sort((a, b) => order.lastIndexOf(a.toLowerCase()) - order.lastIndexOf(b.toLowerCase()))[0]!;
}

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKC")
    // Keep combining marks (\p{M}): Hindi and other Indic vowel signs are part of the word.
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);

function shingles(s: string): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + 1 < w.length; i++) out.add(`${w[i]} ${w[i + 1]}`);
  if (w.length === 1) out.add(w[0]!);
  return out;
}

/** Jaccard similarity of word pairs, 0..1. Two posts saying the same thing in the same words score high. */
export function similarity(a: string, b: string): number {
  const x = shingles(a);
  const y = shingles(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const s of x) if (y.has(s)) both++;
  return both / (x.size + y.size - both);
}

/** Above this, a new draft repeats a recent post too closely and is not submitted. */
export const DUPLICATE_THRESHOLD = 0.45;

export function closestRecent(text: string, recent: string[]): { score: number; index: number } {
  let best = { score: 0, index: -1 };
  recent.forEach((r, index) => {
    const score = similarity(text, r);
    if (score > best.score) best = { score, index };
  });
  return best;
}

export const isDuplicate = (text: string, recent: string[]) => closestRecent(text, recent).score >= DUPLICATE_THRESHOLD;
