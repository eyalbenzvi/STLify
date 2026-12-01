# Roadmap – notes for the engineers (shared by all work packages)

## Extension points left by WP-0 (commit af54453)

- **MJF worker job**: add an entry to `PrepJobMap` / `NestJobMap` / `ImportJobMap` in
  `lib/mjf/jobs/{prep,nest,import}.ts` and a same-named handler in that file. `lib/mjf/jobs.ts`
  only composes. Long jobs must call `ctx.checkpoint()` and honour `ctx.isCancelled()`.
- **Geometry (editor) job**: same pattern in `lib/geometry/jobs/groups/operations.ts`.
- **Editor layer kind**: in its own file, augment `ExtensionLayerMap` (`@/types/design`), call
  `defineLayerKind<L>({type, nameHe, icon, sanitize, build, validate?})`, add it to
  `lib/geometry/registry/areas/<area>.ts`; optional properties panel = one line in
  `components/editor/kinds/<area>Panels.ts`.
- **Editor modifier kind**: augment `ExtensionModifierMap`, call
  `defineModifierKind<"k">({kind, nameHe, createDefault, describe, apply})`, add to the area file.
- **Import rule**: kind files take helpers from `registry/define` and use `import type` for
  `modifiers` / `solids` / `designFile`; anything else is an import cycle that crashes at start-up.
- **Nest settings** live in `lib/nesting/settings.ts`; storage keys in `lib/parts/keys/*`.
- **MjfViewer**: `children` (scene, chamber coordinates), `partChildren` (part coordinates),
  `overlay` (DOM layer). Do not edit the viewer for tool-specific drawing.
- **Export / report hooks**: `perInstanceMesh` on `BuildPackageOptions` (flat 3MF and STL only),
  `extraReportSections` on `ReportContext`.
- Extracted panels: `components/mjf/nest/*`, `components/mjf/prep/*`.

## Rules for every work package

1. Edit only files your package owns (docs/ROADMAP-PLAN.md §9). If you need a change in a file
   owned by someone else, add an extension point of your own instead, or list the needed change
   in your final report under "integration requests" — do not make it.
2. Sources of truth, in this order: ROADMAP-PLAN.md §8 (expert corrections; overrides the tables),
   then the tables, ROADMAP-UX.md (where things live, Hebrew microcopy, `data-testid` names,
   desktop vs mobile), ROADMAP-FLOW.md (gates, invalidation, traceability).
3. Mobile (<1024 px) is deliberately limited: view, confirm, pick from a list, number fields,
   automatic actions. Anything needing drag / picking / sketching is desktop only and shows the
   "זמין במחשב" line on mobile.
4. Every process value is a setting with a default — no magic numbers in algorithms.
5. A geometry change that makes the part worse is refused with an explanation; nothing silent.
6. Tests: unit tests for every algorithm (analytic values where they exist); at least one browser
   test per feature on desktop (1500×950) and one journey on mobile (390×844) per screen touched.
   Existing suites must keep passing: 795 unit (1 skipped), 50 browser.
7. Lint is strict (React-compiler rules: no ref access in render, no setState synchronously in
   effects, no mutation of hook values). `npx eslint .` and `npx tsc --noEmit -p .` must be clean.
8. Honest scope: if a feature cannot reach acceptable quality, ship the reduced scope from §8,
   or leave it out and say so. A feature that silently produces a wrong part is worse than none.
9. Commits: plain messages, no model names, ending with the two trailer lines given in your brief.
   No push, no PR.
