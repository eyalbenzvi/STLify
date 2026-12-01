/**
 * Writes the small STEP files used by the STEP-import tests (test-assets/step/).
 *
 * The files are plain AP214 text built from axis-aligned boxes, so every
 * expected dimension is known exactly. Run by hand when a fixture has to
 * change: `node scripts/makeStepFixtures.mjs`. The output is committed.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const target = join(dirname(fileURLToPath(import.meta.url)), "..", "test-assets", "step");

const UNITS = {
  mm: (id) => [`#${id}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`],
  m: (id) => [`#${id}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));`],
  inch: (id) => [
    `#${id}=(CONVERSION_BASED_UNIT('INCH',#${id + 1})LENGTH_UNIT()NAMED_UNIT(#${id + 2}));`,
    `#${id + 1}=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#${id + 3});`,
    `#${id + 2}=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);`,
    `#${id + 3}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
  ],
};

// Vertex v = x + 2y + 4z; each face counter-clockwise seen from outside.
const FACES = [
  { verts: [0, 2, 3, 1], normal: [0, 0, -1], ref: [1, 0, 0] },
  { verts: [4, 5, 7, 6], normal: [0, 0, 1], ref: [1, 0, 0] },
  { verts: [0, 1, 5, 4], normal: [0, -1, 0], ref: [1, 0, 0] },
  { verts: [2, 6, 7, 3], normal: [0, 1, 0], ref: [1, 0, 0] },
  { verts: [0, 4, 6, 2], normal: [-1, 0, 0], ref: [0, 1, 0] },
  { verts: [1, 3, 7, 5], normal: [1, 0, 0], ref: [0, 1, 0] },
];

const num = (v) => (Number.isInteger(v) ? `${v}.` : String(v));

/**
 * @param {{name: string, unit: "mm"|"m"|"inch", boxes: {origin: number[], size: number[]}[], surfaceOnly?: boolean}} spec
 */
function stepText(spec) {
  const lines = [];
  let next = 1;
  const add = (text) => {
    const id = next++;
    lines.push(`#${id}=${text};`);
    return id;
  };
  const point = (p) => add(`CARTESIAN_POINT('',(${p.map(num).join(",")}))`);
  const direction = (d) => add(`DIRECTION('',(${d.map(num).join(",")}))`);

  const items = [];
  for (const box of spec.boxes) {
    const corner = (v) => [
      box.origin[0] + (v & 1 ? box.size[0] : 0),
      box.origin[1] + (v & 2 ? box.size[1] : 0),
      box.origin[2] + (v & 4 ? box.size[2] : 0),
    ];
    const vertexIds = [];
    for (let v = 0; v < 8; v++) vertexIds.push(add(`VERTEX_POINT('',#${point(corner(v))})`));
    const edges = new Map();
    const edge = (a, b) => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = `${lo}-${hi}`;
      if (!edges.has(key)) {
        const from = corner(lo);
        const to = corner(hi);
        const delta = to.map((c, i) => c - from[i]);
        const length = Math.hypot(...delta);
        const vector = add(`VECTOR('',#${direction(delta.map((c) => c / length))},1.)`);
        const line = add(`LINE('',#${point(from)},#${vector})`);
        edges.set(key, add(`EDGE_CURVE('',#${vertexIds[lo]},#${vertexIds[hi]},#${line},.T.)`));
      }
      return { id: edges.get(key), forward: a === lo };
    };
    const faceIds = [];
    // A surface-only file leaves the top face out: an open shell, no solid.
    const faces = spec.surfaceOnly ? FACES.filter((_, i) => i !== 1) : FACES;
    for (const face of faces) {
      const oriented = face.verts.map((v, i) => {
        const e = edge(v, face.verts[(i + 1) % 4]);
        return add(`ORIENTED_EDGE('',*,*,#${e.id},${e.forward ? ".T." : ".F."})`);
      });
      const loop = add(`EDGE_LOOP('',(${oriented.map((o) => `#${o}`).join(",")}))`);
      const bound = add(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      const placement = add(`AXIS2_PLACEMENT_3D('',#${point(corner(face.verts[0]))},#${direction(face.normal)},#${direction(face.ref)})`);
      const plane = add(`PLANE('',#${placement})`);
      faceIds.push(add(`ADVANCED_FACE('',(#${bound}),#${plane},.T.)`));
    }
    const list = faceIds.map((f) => `#${f}`).join(",");
    if (spec.surfaceOnly) {
      const shell = add(`OPEN_SHELL('',(${list}))`);
      items.push(add(`SHELL_BASED_SURFACE_MODEL('',(#${shell}))`));
    } else {
      const shell = add(`CLOSED_SHELL('',(${list}))`);
      items.push(add(`MANIFOLD_SOLID_BREP('${spec.name}',#${shell})`));
    }
  }

  const axis = add(`AXIS2_PLACEMENT_3D('',#${point([0, 0, 0])},#${direction([0, 0, 1])},#${direction([1, 0, 0])})`);
  const lengthUnit = next;
  const unitLines = UNITS[spec.unit](lengthUnit);
  lines.push(...unitLines);
  next += unitLines.length;
  const angleUnit = add(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const solidAngleUnit = add(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#${lengthUnit},'distance_accuracy_value','')`);
  const context = add(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lengthUnit},#${angleUnit},#${solidAngleUnit}))REPRESENTATION_CONTEXT('',''))`
  );
  const representationKind = spec.surfaceOnly ? "MANIFOLD_SURFACE_SHAPE_REPRESENTATION" : "ADVANCED_BREP_SHAPE_REPRESENTATION";
  const representation = add(`${representationKind}('',(#${axis},${items.map((i) => `#${i}`).join(",")}),#${context})`);
  const appContext = add(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appContext})`);
  const productContext = add(`PRODUCT_CONTEXT('',#${appContext},'mechanical')`);
  const product = add(`PRODUCT('${spec.name}','${spec.name}','',(#${productContext}))`);
  const formation = add(`PRODUCT_DEFINITION_FORMATION('','',#${product})`);
  const definitionContext = add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appContext},'design')`);
  const definition = add(`PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`);
  const shape = add(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(#${shape},#${representation})`);

  return [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION(('${spec.name}'),'2;1');`,
    `FILE_NAME('${spec.name}.step','2026-01-01T00:00:00',(''),(''),'','scripts/makeStepFixtures.mjs','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}

mkdirSync(target, { recursive: true });
const write = (file, text) => {
  writeFileSync(join(target, file), text);
  console.log(`makeStepFixtures: ${file} (${text.length} bytes)`);
};

const box = stepText({ name: "box-20x30x10", unit: "mm", boxes: [{ origin: [0, 0, 0], size: [20, 30, 10] }] });
write("box-20x30x10.step", box);
// 1 x 2 x 0.5 inch = 25.4 x 50.8 x 12.7 mm.
write("box-inch.stp", stepText({ name: "box-inch", unit: "inch", boxes: [{ origin: [0, 0, 0], size: [1, 2, 0.5] }] }));
write(
  "two-boxes.step",
  stepText({
    name: "two-boxes",
    unit: "mm",
    boxes: [
      { origin: [0, 0, 0], size: [20, 30, 10] },
      { origin: [40, 0, 0], size: [10, 10, 10] },
    ],
  })
);
write("surface-only.step", stepText({ name: "surface-only", unit: "mm", boxes: [{ origin: [0, 0, 0], size: [20, 30, 10] }], surfaceOnly: true }));
// Cut off in the middle of the data section: what a failed upload looks like.
write("truncated.step", box.slice(0, Math.floor(box.length * 0.4)));
