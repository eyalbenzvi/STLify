/**
 * The line shown on a narrow screen in place of a control that needs a
 * pointer and room (docs/ROADMAP-UX.md §1.7): never a disabled button, never
 * a silent omission.
 */
export function DesktopOnlyLine({ whatHe, testId }: { whatHe: string; testId: string }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-slate-500" data-testid={testId}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="3" y="4" width="18" height="12" rx="1.5" />
        <path d="M8 20h8M12 16v4" />
      </svg>
      <span>זמין במחשב: {whatHe}</span>
    </p>
  );
}
