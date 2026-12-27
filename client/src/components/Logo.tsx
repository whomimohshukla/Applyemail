type LogoMarkProps = {
  size?: number;
  className?: string;
  /**
   * "dark" (default) = primary palette for light surfaces.
   * "light" = high-contrast palette for dark surfaces (sidebar, chat bubble).
   */
  tone?: "dark" | "light";
};

/**
 * ApplyEmail brand mark — an interlocking communication loop.
 *
 * Two rounded forms (pine + coral) chase each other around a shared centre
 * while a butter-gold dot holds the middle: two parties, one opportunity,
 * with intelligence at the core. Flat, geometric and scalable, with no
 * gradients, filters or external assets.
 */
export function LogoMark({ size = 32, className = "", tone = "dark" }: LogoMarkProps) {
  const onDark = tone === "light";
  const pine = onDark ? "#B1EECD" : "#1E855B";
  const coral = onDark ? "#F6715C" : "#F55B43";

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
      <path
        d="M14 38.5V23A9 9 0 0 1 23 14H37.5"
        stroke={pine}
        strokeWidth="11"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M50 25.5V41A9 9 0 0 1 41 50H25.5"
        stroke={coral}
        strokeWidth="11"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="32" r="5" fill="#FCD571" />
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
