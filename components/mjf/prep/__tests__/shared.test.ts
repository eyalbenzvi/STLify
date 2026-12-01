import { describe, expect, it } from "vitest";
import { customerChangeRecordHe, newBlockersHe } from "../shared";

describe("the record of customer-geometry changes that travels to nesting (G1b)", () => {
  it("is absent when nothing was changed", () => {
    expect(customerChangeRecordHe([], { initials: "AB", reference: "PO-1" })).toBeUndefined();
  });

  it("carries every change and the sign-off", () => {
    const line = customerChangeRecordHe(["ריקון, דופן 2.5 מ״מ: נחסכו 40% מהחומר", "2 חורי ניקוז נקדחו בחלק"], { initials: " AB ", reference: "PO-1" });
    expect(line).toBe("שונה: ריקון, דופן 2.5 מ״מ: נחסכו 40% מהחומר; 2 חורי ניקוז נקדחו בחלק. אושר ע״י AB, אסמכתה PO-1");
  });

  it("still carries the changes when nobody signed, and says so", () => {
    for (const approval of [null, { initials: "A", reference: "" }, { initials: "AB", reference: " " }]) {
      const line = customerChangeRecordHe(["ריקון, דופן 2.5 מ״מ: נחסכו 40% מהחומר"], approval);
      expect(line).toContain("שונה: ריקון");
      expect(line).toContain("לא נרשם אישור");
      expect(line).not.toContain("אושר ע״י");
    }
  });
});

describe("what an operation made worse", () => {
  const f = (id: string, severity: "error" | "warn" | "info", titleHe = id) => ({ id, severity, titleHe });
  it("is silent when nothing new blocks printing", () => {
    expect(newBlockersHe({ findings: [f("thinWall", "warn")] }, { findings: [f("thinWall", "warn"), f("narrowGap", "warn")] })).toBeNull();
    expect(newBlockersHe({ findings: [f("meshOpen", "error")] }, { findings: [f("meshOpen", "error")] })).toBeNull();
    expect(newBlockersHe(null, { findings: [f("meshOpen", "error")] })).toBeNull();
  });
  it("names a finding that became blocking, but not the one the operation itself explains", () => {
    const after = { findings: [f("trappedPowder", "error", "אבקה כלואה"), f("thinWall", "error", "דפנות דקות מדי")] };
    const line = newBlockersHe({ findings: [f("thinWall", "warn", "דפנות דקות")] }, after, ["trappedPowder"]);
    expect(line).toContain("״דפנות דקות מדי״");
    expect(line).not.toContain("אבקה כלואה");
    expect(newBlockersHe({ findings: [] }, after)).toContain("נוספו בעיות");
  });
});
