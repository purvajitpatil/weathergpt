/** When a trip starts, for the assistant's travel tool. */
import { describe, expect, it } from "vitest";
import { departureTime } from "../src/server/services/travel";

describe("when a trip starts", () => {
  const now = Date.parse("2026-12-28T20:30:00Z"); // 02:00 on the 29th in India
  it.each([
    [undefined, "2026-12-28T20:30:00.000Z"], ["tomorrow", "2026-12-30T02:30:00.000Z"], ["2026-12-30T18:00", "2026-12-30T12:30:00.000Z"],
    ["2026-12-30T18:00:00Z", "2026-12-30T18:00:00.000Z"], ["2026-12-30", "2026-12-30T02:30:00.000Z"], ["soon", "2026-12-28T20:30:00.000Z"],
  ])("%s", (text, expected) => { expect(departureTime(text, "Asia/Kolkata", now).toISOString()).toBe(expected); });
});
