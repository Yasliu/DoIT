import { describe, expect, it } from "vitest";
import {
  classifyDueDate,
  expandNaturalDueDatesInText,
  extractTaskDueDate,
  formatDueDateLabel,
  nextOpenDueDate,
  parseDateKey,
  resolveNaturalDateToken,
  setTaskDueDate,
  stripTaskDueDate,
} from "./taskDates";

describe("taskDates", () => {
  // Thursday, Dec 3, 2026
  const thursday = new Date(2026, 11, 3, 14, 30, 0);

  it("extracts valid @YYYY-MM-DD dates and ignores emails, code, and invalid dates", () => {
    expect(extractTaskDueDate("Ship release @2026-12-08 #v1")).toBe("2026-12-08");
    expect(extractTaskDueDate("(@2026-12-08) Review docs")).toBe("2026-12-08");
    expect(extractTaskDueDate("Finish today @2026-12-08.")).toBe("2026-12-08");
    expect(extractTaskDueDate("Email bob@2026-12-08.com please")).toBeNull();
    expect(extractTaskDueDate("Keep `@2026-12-08` in code")).toBeNull();
    expect(extractTaskDueDate("Bad month @2026-13-01")).toBeNull();
    expect(extractTaskDueDate("Non-leap feb @2026-02-29")).toBeNull();
    expect(parseDateKey("2028-02-29")).not.toBeNull();
  });

  it("strips and replaces due dates while keeping inline code intact", () => {
    expect(stripTaskDueDate("Pay rent @2026-12-08 quickly")).toBe("Pay rent quickly");
    expect(stripTaskDueDate("Check `@2026-12-01` syntax @2026-12-08")).toBe("Check `@2026-12-01` syntax");
    expect(setTaskDueDate("Draft spec @2026-12-05 #work", "2026-12-10")).toBe(
      "Draft spec #work @2026-12-10",
    );
    expect(setTaskDueDate("Draft spec @2026-12-05", null)).toBe("Draft spec");
  });

  it("resolves natural date tokens accurately including weekdays and wrap-around", () => {
    expect(resolveNaturalDateToken("@today", thursday)).toBe("2026-12-03");
    expect(resolveNaturalDateToken("@tomorrow", thursday)).toBe("2026-12-04");
    expect(resolveNaturalDateToken("@fri", thursday)).toBe("2026-12-04");
    // Thursday asking for @thursday picks next Thursday (+7 days)
    expect(resolveNaturalDateToken("@thu", thursday)).toBe("2026-12-10");
    // Next Monday from Thu Dec 3 is Dec 7
    expect(resolveNaturalDateToken("@next-week", thursday)).toBe("2026-12-07");
    expect(resolveNaturalDateToken("@tom", thursday)).toBeNull();
    expect(expandNaturalDueDatesInText("Ask @tom @tomorrow and keep `@today`", thursday)).toBe(
      "Ask @tom @2026-12-04 and keep `@today`",
    );
  });

  it("classifies overdue, today, upcoming, and later buckets and formats labels", () => {
    expect(classifyDueDate("2026-12-02", thursday)).toBe("overdue");
    expect(classifyDueDate("2026-12-03", thursday)).toBe("today");
    expect(classifyDueDate("2026-12-08", thursday)).toBe("upcoming");
    expect(classifyDueDate("2026-12-18", thursday)).toBe("later");
    expect(classifyDueDate(null, thursday)).toBe("none");

    expect(formatDueDateLabel("2026-12-02", thursday)).toBe("Yesterday");
    expect(formatDueDateLabel("2026-12-03", thursday)).toBe("Today");
    expect(formatDueDateLabel("2026-12-04", thursday)).toBe("Tomorrow");
    expect(formatDueDateLabel("2026-12-08", thursday)).toBe("Tue, Dec 8");
    expect(formatDueDateLabel("2027-01-04", thursday)).toBe("Jan 4, 2027");
  });

  it("finds a note's next due date among its open tasks only", () => {
    const line = (text: string, is_todo = true, completed = false) => ({ text, is_todo, completed });
    expect(
      nextOpenDueDate([
        line("Ship @2026-12-20"),
        line("Done already @2026-12-01", true, true),
        line("Plain text @2026-12-02", false),
        line("Review @2026-12-09"),
      ]),
    ).toBe("2026-12-09");
    expect(nextOpenDueDate([line("No date")])).toBeNull();
  });
});
