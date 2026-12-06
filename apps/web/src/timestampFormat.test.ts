import { describe, expect, it } from "vite-plus/test";

import {
  formatDayAwareTimestamp,
  formatUpcomingOrBareUtcDate,
  formatUpcomingTimestamp,
} from "./timestampFormat";

// Node re-resolves the default zone when TZ is assigned, like a renderer after the OS zone changes.
function useTimeZone(timeZone: string): Disposable {
  const previous = process.env.TZ;
  process.env.TZ = timeZone;
  return {
    [Symbol.dispose]: () => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    },
  };
}

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});
describe("formatUpcomingOrBareUtcDate", () => {
  it("preserves valid bare YYYY-MM-DD dates in UTC across negative offsets and rejects invalid dates", () => {
    using _zone = useTimeZone("America/New_York");
    expect(
      formatUpcomingOrBareUtcDate("2099-07-01", "12-hour", Date.UTC(2099, 5, 15), "en-US"),
    ).toBe("Jul 1, 2099");
    expect(
      formatUpcomingOrBareUtcDate("2099-13-01", "12-hour", Date.UTC(2099, 5, 15), "en-US"),
    ).toBeNull();
    expect(
      formatUpcomingOrBareUtcDate("2099-02-30", "12-hour", Date.UTC(2099, 5, 15), "en-US"),
    ).toBeNull();
    expect(
      formatUpcomingOrBareUtcDate("not-a-timestamp", "12-hour", Date.UTC(2099, 5, 15), "en-US"),
    ).toBeNull();
  });
});
