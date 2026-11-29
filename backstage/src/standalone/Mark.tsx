// Troupe's mark beside the page's heading: the orbit, in the page's ink, and the arriving message
// in the brand's signal. The same drawing as brand/troupe-mark.svg.

/** The mark, decorative: the heading beside it names the page. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 64 64" aria-hidden="true">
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
        stroke="#ff5a36"
        strokeWidth="3.5"
        strokeLinecap="round"
        opacity="0.5"
      />
      <circle cx="13" cy="32" r="5" fill="#ff5a36" />
    </svg>
  );
}
