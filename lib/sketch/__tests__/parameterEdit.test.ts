/**
 * Renaming and deleting a parameter (F-27): no expression is left pointing
 * at a name that does not exist.
 */

import { describe, expect, it } from "vitest";
import type { DesignDocument, DesignLayer } from "@/types/design";
import { emptyDocument } from "@/lib/geometry/documentTemplates";
import { expressionDependencies, resolveParameters } from "@/lib/geometry/expression";
import { deleteParameter, parameterNameProblem, parameterUsage, renameInExpression, renameParameter } from "../parameterEdit";

function family(): DesignDocument {
  const layer = {
    id: "layer_a",
    type: "extrudeFeature",
    name: "הוצאה 1",
    visible: true,
    locked: false,
    depthMm: 7,
    modifiers: [{ id: "mod_1", kind: "holeWizard", enabled: true, u: 3 }],
    bindings: { depthMm: "thickness + 2", "modifiers.mod_1.u": "length / 2 - 5", other: "12" },
  } as unknown as DesignLayer;
  return {
    ...emptyDocument(),
    layers: [layer],
    parameters: [
      { name: "length", value: 40, expression: "", noteHe: "" },
      { name: "thickness", value: 5, expression: "", noteHe: "" },
      { name: "double", value: 0, expression: "max(length, 10) * 2", noteHe: "" },
    ],
    configurations: [{ id: "c1", name: "S", values: { length: 30, thickness: 4 } }],
  };
}

describe("parameter rename and delete", () => {
  it("rename rewrites whole identifiers only, and never a function name", () => {
    expect(renameInExpression("len * 2 + length + len2", "len", "L")).toBe("L * 2 + length + len2");
    expect(renameInExpression("max(max, 2)", "max", "top")).toBe("max(top, 2)");
    expect(renameInExpression("עובי*2", "עובי", "t")).toBe("t*2");
  });

  it("counts the fields and parameters that use a name", () => {
    const usage = parameterUsage(family(), "length");
    expect(usage).toEqual({ fields: 1, parameters: 1, layerNames: ["הוצאה 1"] });
    expect(parameterUsage(family(), "double").fields).toBe(0);
  });

  it("a rename follows into bindings, other parameters and configurations", () => {
    const renamed = renameParameter(family(), "length", "אורך");
    const layer = renamed.layers[0];
    expect(layer.bindings?.["modifiers.mod_1.u"]).toBe("אורך / 2 - 5");
    expect(layer.bindings?.depthMm).toBe("thickness + 2");
    expect(renamed.parameters?.[2].expression).toBe("max(אורך, 10) * 2");
    expect(renamed.configurations?.[0].values).toEqual({ אורך: 30, thickness: 4 });
    // Nothing refers to the old name any more, and the values are unchanged.
    const all = [...Object.values(layer.bindings ?? {}), ...(renamed.parameters ?? []).map((p) => p.expression)];
    expect(all.flatMap((e) => expressionDependencies(e))).not.toContain("length");
    expect(resolveParameters(renamed.parameters ?? []).values.get("double")).toBe(80);
  });

  it("a delete turns every field that used the parameter into its current number", () => {
    const deleted = deleteParameter(family(), "length");
    const layer = deleted.layers[0] as unknown as { bindings: Record<string, string>; modifiers: { u: number }[]; depthMm: number };
    expect(layer.bindings["modifiers.mod_1.u"]).toBeUndefined();
    expect(layer.modifiers[0].u).toBe(15); // 40 / 2 - 5, not the stale 3
    expect(layer.bindings.depthMm).toBe("thickness + 2");
    expect(deleted.parameters?.map((p) => p.name)).toEqual(["thickness", "double"]);
    expect(deleted.parameters?.[1]).toMatchObject({ value: 80, expression: "" });
    expect(deleted.configurations?.[0].values).toEqual({ thickness: 4 });
  });

  it("refuses names the expressions could not use", () => {
    const document = family();
    expect(parameterNameProblem(document, "", 0)).toContain("שם");
    expect(parameterNameProblem(document, "my width", 0)).toContain("בלי רווחים");
    expect(parameterNameProblem(document, "2x", 0)).not.toBeNull();
    expect(parameterNameProblem(document, "sqrt", 0)).toContain("שמור");
    expect(parameterNameProblem(document, "thickness", 0)).toContain("כבר יש");
    expect(parameterNameProblem(document, "length", 0)).toBeNull();
    expect(parameterNameProblem(document, "רוחב_2", 0)).toBeNull();
  });
});
