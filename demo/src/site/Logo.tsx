// Troupe's logo, inline so it takes the page's ink in light and dark: the orbit mark and the
// outlined wordmark. The files in brand/ are the same drawing with the colours fixed.
import { LOGO_HEIGHT, LOGO_WIDTH, WORDMARK_PATH } from './logo-paths.ts';

/** The mark, in its 64-unit square: an actor's orbit, with a message arriving from the left. */
export function Mark() {
  return (
    <>
      <path
        d="M14.7 22A20 20 0 1 1 14.7 42"
        fill="none"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx="32" cy="32" r="7" fill="currentColor" />
      <line
        x1="1"
        y1="32"
        x2="13"
        y2="32"
        className="logo-signal-stroke"
        strokeWidth="3.5"
        strokeLinecap="round"
        opacity="0.5"
      />
      <circle cx="13" cy="32" r="5" className="logo-signal" />
    </>
  );
}

/** The lockup: the mark at 1.5 times, then "troupe". Its accessible name is "Troupe". */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${String(LOGO_WIDTH)} ${String(LOGO_HEIGHT)}`}
      role="img"
      aria-label="Troupe"
    >
      <g transform="scale(1.5)">
        <Mark />
      </g>
      <path d={WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
