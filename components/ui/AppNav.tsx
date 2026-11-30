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

/**
 * `stretch`: on a phone the three sections share the full width of the bar
 * as one segmented control with finger-sized tabs. Opt-in, so a header that
 * was laid out around the compact form keeps it.
 */
export function AppNav({ current, stretch }: { current: AppSection; stretch?: boolean }) {
  const tab = stretch ? "max-lg:min-h-11 max-sm:flex-1 max-sm:px-2" : "";
  return (
    <div className={`flex min-w-0 items-center gap-3 ${stretch ? "max-sm:w-full max-sm:gap-2" : ""}`}>
      <span className={`text-base font-bold tracking-tight text-slate-800 ${stretch ? "max-[400px]:text-sm" : ""}`}>PrintCraft</span>
      <nav aria-label="חלקי התוכנה" className={`flex min-w-0 gap-1 rounded-lg bg-slate-100 p-1 ${stretch ? "max-sm:flex-1" : ""}`}>
        {SECTIONS.map((s) => (
          <a
            key={s.href}
            href={s.href}
            title={s.hintHe}
            aria-current={s.href === current ? "page" : undefined}
            data-testid={`nav-${s.href === "/" ? "editor" : s.href.slice(1)}`}
            className={`flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${tab} ${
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
