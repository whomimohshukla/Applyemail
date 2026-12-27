type LogoMarkProps = {
  size?: number;
  className?: string;
  /**
   * "dark" (default) = warm cream tile tuned for light surfaces.
   * "light" = slightly brighter tile for dark surfaces.
   */
  tone?: "dark" | "light";
};

/**
 * ApplyEmail brand mark — a warm cream tile bearing a deep pine "A" with a
 * rust crossbar. The monogram is the "apply"; the rust stroke echoes the
 * script "email" in the wordmark. Flat, bold geometry stays legible from
 * 16px favicon to full-page loading use.
 */
export function LogoMark({ size = 32, className = "", tone = "dark" }: LogoMarkProps) {
  const light = tone === "light";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ae-logo ${className}`}
      role="img"
      aria-label="ApplyEmail"
    >
      {/* Cream tile + warm hairline rim */}
      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="18"
        fill={light ? "#fffaf2" : "#fff9ee"}
      />
      <rect
        x="3.75"
        y="3.75"
        width="56.5"
        height="56.5"
        rx="17.25"
        stroke={light ? "#e7dcc6" : "#d9ceb8"}
        strokeWidth="1.5"
      />

      {/* Pine monogram A with rust crossbar */}
      <path
        d="M16.5 50.5 32 13.5 47.5 50.5"
        stroke="#124f3a"
        strokeWidth="7.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 37.5h16"
        stroke="#f55b43"
        strokeWidth="6.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Wordmark — inherits font-size and colour from its parent so it fits the
 * navbar, footer and auth card without duplicate sizing rules.
 */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`font-sans font-semibold tracking-[-.04em] ${className}`}>
      apply
      <span className="ml-[0.06em] font-script text-[1.4em] font-semibold leading-none text-[#a42615]">email</span>
    </span>
  );
}
