import { describe, expect, it } from "vitest";
import { customerChangeRecordHe } from "../shared";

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
