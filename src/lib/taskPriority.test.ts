import { describe, expect, it } from "vitest";
import { extractTaskPriority, setTaskPriority, stripTaskPriority } from "./taskPriority";

describe("taskPriority", () => {
  it("extracts only !high and !low (case-insensitive) and respects boundaries", () => {
    expect(extractTaskPriority("Rotate the signing key !high")).toBe("high");
    expect(extractTaskPriority("Pay bill !HIGH")).toBe("high");
    expect(extractTaskPriority("(!low) Tidy later")).toBe("low");
    expect(extractTaskPriority("Finish now !High.")).toBe("high");
    expect(extractTaskPriority("First wins: !low then !high")).toBe("low");

    expect(extractTaskPriority("No mark here")).toBe("normal");
    expect(extractTaskPriority("Try !med or !p1 or !p2 or !p3")).toBe("normal");
    expect(extractTaskPriority("The !highest bar")).toBe("normal");
    expect(extractTaskPriority("Ship it!high")).toBe("normal");
    expect(extractTaskPriority("Run `grep !high` in logs")).toBe("normal");
    expect(extractTaskPriority("Read [notes !high](https://example.com) or https://a.co/#!low")).toBe("normal");
  });

  it("strips only the first counting mark and preserves code/spacing", () => {
    expect(stripTaskPriority("Fix bug @2026-12-08 !high #bug")).toBe("Fix bug @2026-12-08 #bug");
    expect(stripTaskPriority("First !low then !high")).toBe("First then !high");
    expect(stripTaskPriority("Run `grep !high` !low")).toBe("Run `grep !high`");
    expect(setTaskPriority("Draft spec @2026-12-05 !low", "high")).toBe("Draft spec @2026-12-05 !high");
    expect(setTaskPriority("Draft spec !high", "normal")).toBe("Draft spec");
  });
});
