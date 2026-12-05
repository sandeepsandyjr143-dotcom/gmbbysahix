import { describe, expect, it } from "vitest";
import { dueDates, isDuplicate, localToday, pickTopic, publishInstant, similarity, weekdayOf } from "./content-plans/schedule";

const IST = "Asia/Kolkata";
const daily = { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], publishTime: "10:00", timeZone: IST, leadDays: 1 };

describe("content plan scheduling", () => {
  it("10:00 in Asia/Kolkata is 04:30 UTC", () => {
    expect(publishInstant("2026-11-16", "10:00", IST).toISOString()).toBe("2026-11-16T04:30:00.000Z");
  });

  it("uses the local date, not UTC: 23:00 UTC on the 15th is already the 16th in India", () => {
    expect(localToday(new Date("2026-11-15T23:00:00Z"), IST)).toBe("2026-11-16");
  });

  it("drafts today and tomorrow ahead of the send time, and skips today once it is too close", () => {
    // 08:00 IST on Monday 16 Nov: today 10:00 is 2 h away (kept), tomorrow is kept.
    expect(dueDates(daily, new Date("2026-11-16T02:30:00Z")).map((d) => d.date)).toEqual(["2026-11-16", "2026-11-17"]);
    // 09:45 IST: today's 10:00 is 15 minutes away, under the 30-minute minimum.
    expect(dueDates(daily, new Date("2026-11-16T04:15:00Z")).map((d) => d.date)).toEqual(["2026-11-17"]);
  });

  it("only posting days", () => {
    expect(weekdayOf("2026-11-16")).toBe(1);
    const monWedFri = { ...daily, daysOfWeek: [1, 3, 5], leadDays: 3 };
    // From Monday 08:00 IST: Mon 16, (Tue 17 no), Wed 18, (Thu 19 no).
    expect(dueDates(monWedFri, new Date("2026-11-16T02:30:00Z")).map((d) => d.date)).toEqual(["2026-11-16", "2026-11-18"]);
  });

  it("lead 0 means today only", () => {
    expect(dueDates({ ...daily, leadDays: 0 }, new Date("2026-11-16T02:30:00Z")).map((d) => d.date)).toEqual(["2026-11-16"]);
  });
});

describe("topics", () => {
  const topics = ["Service spotlight", "Care tip", "Team and clinic", "Seasonal reminder"];

  it("rotates and skips topics used recently", () => {
    const first = pickTopic(topics, [], "2026-11-16")!;
    expect(topics).toContain(first);
    const second = pickTopic(topics, [first], "2026-11-16")!;
    expect(second).not.toBe(first);
  });

  it("falls back to the least recently used topic when all were used", () => {
    expect(pickTopic(["A", "B"], ["B", "A"], "2026-11-16")).toBe("B");
  });

  it("no topics: the AI chooses", () => {
    expect(pickTopic([" "], [], "2026-11-16")).toBeNull();
  });
});

describe("duplicate detection", () => {
  const a = "Visit Smile Dental in Indiranagar for gentle teeth cleaning. Our team makes every visit calm and easy. Book your check-up today.";
  it("flags a near copy and lets a fresh post through", () => {
    const nearCopy = "Visit Smile Dental in Indiranagar for gentle teeth cleaning. Our friendly team makes every visit calm and easy. Book a check-up today.";
    const fresh = "Did you know flossing once a day protects your gums? Ask us at your next visit for simple tips that fit your routine.";
    expect(similarity(a, a)).toBe(1);
    expect(isDuplicate(nearCopy, [a])).toBe(true);
    expect(isDuplicate(fresh, [a])).toBe(false);
  });
  it("handles empty text and non-Latin scripts", () => {
    expect(similarity("", a)).toBe(0);
    expect(similarity("दांतों की सफाई के लिए आज ही आएं", "दांतों की सफाई के लिए आज ही आएं")).toBe(1);
  });
});
