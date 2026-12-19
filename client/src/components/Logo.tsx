type LogoMarkProps = {
  size?: number;
  className?: string;
  /**
   * "dark" (default) = sage tile with a paper envelope and apricot paper
   * plane — built for light surfaces. "light" = paper tile with sage envelope
   * and apricot plane — for dark surfaces. Neither tone uses a black tile.
   */
  tone?: "dark" | "light";
};

/**
 * ApplyEmail brand mark.
 *
 * A paper envelope with a sage V-fold and an apricot paper plane lifting off
 * its top-right corner — the whole cold-email loop (research, write, send,
 * follow up) in one friendly mark. Warm sage/paper/apricot palette, legible
 * from 16px favicon to presentation size, with no dark tile.
 */
export function LogoMark({ size = 32, className = "", tone = "dark" }: LogoMarkProps) {
  if (tone === "light") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        className={className}
        role="img"
        aria-label="ApplyEmail"
      >
        <rect x="1" y="1" width="46" height="46" rx="14" fill="#fffdfa" stroke="#c9d8ba" strokeWidth="1.6" />
        <rect x="4.6" y="4.6" width="38.8" height="38.8" rx="11" stroke="rgba(63, 91, 54, 0.12)" strokeWidth="1.1" />
        <rect x="9" y="21" width="28" height="18" rx="4.6" fill="#8fae78" />
        <path
          d="M12 23.9 23 31.5l11-7.6"
          stroke="#fffdfa"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M41 6.8 20.4 15.4l8.3 3.5Z" fill="#ef8556" />
        <path d="M41 6.8 28.7 18.9 32 26.9Z" fill="#d9703f" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      role="img"
      aria-label="ApplyEmail"
    >
      <rect x="1" y="1" width="46" height="46" rx="14" fill="#8fae78" stroke="#6f935b" strokeWidth="1.5" />
      <rect x="4.6" y="4.6" width="38.8" height="38.8" rx="11" stroke="rgba(255, 253, 250, 0.36)" strokeWidth="1.1" />
      <rect x="9.5" y="21" width="29" height="18.5" rx="4.6" fill="#fffdfa" />
      <path
        d="M12.6 23.9 24 32.3l11.4-8.4"
        stroke="#557648"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M40.2 6.9 17.4 15.9l8.6 3.7Z" fill="#ef8556" />
      <path d="M40.2 6.9 26 19.6l3.5 8.3Z" fill="#d9703f" />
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
      <span className="ml-[0.06em] font-script text-[1.4em] font-semibold leading-none text-[#9f4321]">email</span>
    </span>
  );
}
