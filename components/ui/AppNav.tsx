/**
 * The one top-level navigation of the app, shared by the editor and both
 * MJF modules so that moving between them feels like changing tabs in one
 * product rather than visiting three different sites.
 *
 * Plain anchors, not next/link: each part owns a WASM kernel and a worker,
 * and a full navigation is what releases them.
 */

export type AppSection = "/" | "/mjf-prep" | "/mjf-nest";

const SECTIONS: { href: AppSection; labelHe: string; hintHe: string }[] = [
  { href: "/", labelHe: "עורך", hintHe: "עיצוב מודלים להדפסה" },
  { href: "/mjf-prep", labelHe: "הכנת חלק", hintHe: "בדיקה ושיפור של חלק ל-HP Jet Fusion" },
  { href: "/mjf-nest", labelHe: "קינון עוגות", hintHe: "סידור חלקים רבים בתא ההדפסה" },
];

export function AppNav({ current }: { current: AppSection }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-base font-bold tracking-tight text-slate-800">PrintCraft</span>
      <nav aria-label="חלקי התוכנה" className="flex gap-1 rounded-lg bg-slate-100 p-1">
        {SECTIONS.map((s) => (
          <a
            key={s.href}
            href={s.href}
            title={s.hintHe}
            aria-current={s.href === current ? "page" : undefined}
            data-testid={`nav-${s.href === "/" ? "editor" : s.href.slice(1)}`}
            className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
              s.href === current ? "bg-white font-bold text-slate-900 shadow-sm" : "text-slate-600 hover:bg-white/60"
            }`}
          >
            {s.labelHe}
          </a>
        ))}
      </nav>
    </div>
  );
}
