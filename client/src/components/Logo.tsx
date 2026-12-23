import { useId } from "react";

type LogoMarkProps = {
  size?: number;
  className?: string;
  /**
   * "dark" (default) = deep pine tile built for light surfaces.
   * "light" = slightly brighter tile + rim glow for dark surfaces.
   * Both use the same glossy 3D tile, gold rim and sculpted paper plane.
   */
  tone?: "dark" | "light";
};

/**
 * ApplyEmail brand mark — a 3D enamel badge.
 *
 * A glossy pine-to-forest tile with a gold/sage bevel rim, a faint seal ring
 * and flight trail, and a sculpted origami paper plane lifting off the top
 * right: the whole cold-outreach loop (research → write → send → follow up)
 * in one official-feeling mark. Subtle CSS motion (plane hover, moving trail,
 * slow seal orbit and a periodic sheen) lives in index.css under `.ae-logo-*`
 * and is disabled for prefers-reduced-motion.
 */
export function LogoMark({ size = 32, className = "", tone = "dark" }: LogoMarkProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const id = (name: string) => `ae-${name}-${uid}`;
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
      <defs>
        <linearGradient
          id={id("tile")}
          x1="14"
          y1="4"
          x2="50"
          y2="60"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor={light ? "#528c5a" : "#43764a"} />
          <stop offset="0.5" stopColor={light ? "#2b5832" : "#234929"} />
          <stop offset="1" stopColor={light ? "#153421" : "#0f2517"} />
        </linearGradient>
        <linearGradient
          id={id("rim")}
          x1="7"
          y1="4"
          x2="57"
          y2="60"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor={light ? "#fff2c8" : "#f9e9b8"} />
          <stop offset="0.42" stopColor={light ? "#c9dfa9" : "#bad29a"} />
          <stop offset="1" stopColor={light ? "#7da167" : "#6d905a"} />
        </linearGradient>
        <radialGradient
          id={id("gloss")}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(19 11) rotate(50) scale(42 32)"
        >
          <stop stopColor="#ffffff" stopOpacity="0.52" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={id("wingA")}
          x1="15"
          y1="25"
          x2="47"
          y2="12"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#eadfc8" />
          <stop offset="0.48" stopColor="#fffdf8" />
          <stop offset="1" stopColor="#fff9ee" />
        </linearGradient>
        <linearGradient
          id={id("wingB")}
          x1="34"
          y1="35"
          x2="50"
          y2="49"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#ffd7ad" />
          <stop offset="0.44" stopColor="#f79a63" />
          <stop offset="1" stopColor="#d55d2c" />
        </linearGradient>
        <linearGradient
          id={id("trail")}
          x1="10"
          y1="43"
          x2="44"
          y2="51"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#f6dfa0" stopOpacity="0.08" />
          <stop offset="0.42" stopColor="#f6dfa0" />
          <stop offset="1" stopColor="#ef8556" stopOpacity="0.18" />
        </linearGradient>
        <clipPath id={id("clip")}>
          <rect x="4" y="3.5" width="56" height="56" rx="17" />
        </clipPath>
        <filter
          id={id("planeShadow")}
          x="8"
          y="6"
          width="52"
          height="54"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feDropShadow
            dx="0"
            dy="2.2"
            stdDeviation="1.8"
            floodColor="#041006"
            floodOpacity="0.55"
          />
        </filter>
        <filter
          id={id("tileShadow")}
          x="-10%"
          y="-10%"
          width="125%"
          height="135%"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feDropShadow
            dx="0"
            dy="2.5"
            stdDeviation="2.4"
            floodColor="#07150a"
            floodOpacity={light ? "0.5" : "0.4"}
          />
        </filter>
      </defs>

      {/* 3D tile with soft contact shadow */}
      <g filter={`url(#${id("tileShadow")})`}>
        <rect x="4" y="3.5" width="56" height="56" rx="17" fill={`url(#${id("tile")})`} />
      </g>

      {/* Glass gloss + bottom depth, clipped to the tile */}
      <g clipPath={`url(#${id("clip")})`}>
        <rect x="4" y="3.5" width="56" height="56" fill={`url(#${id("gloss")})`} />
        <circle cx="54" cy="52" r="22" fill="#081c0e" opacity="0.38" />
        <path d="M4 50.5c9 3.4 19 6.6 28 9.8L60 60v4H4Z" fill="#041008" opacity="0.35" />
      </g>

      {/* Gold/sage bevel rim + inner highlight */}
      <rect
        x="4.7"
        y="4.2"
        width="54.6"
        height="54.6"
        rx="16.4"
        stroke={`url(#${id("rim")})`}
        strokeWidth="1.4"
      />
      <rect
        x="6.1"
        y="5.6"
        width="51.8"
        height="51.8"
        rx="15"
        stroke="#ffffff"
        strokeOpacity="0.14"
        strokeWidth="0.9"
      />

      {/* Embossed seal ring + slow orbit */}
      <circle cx="32" cy="31.5" r="23.5" stroke="#fffdfa" strokeOpacity="0.09" strokeWidth="0.8" />
      <circle
        className="ae-logo-orbit"
        cx="32"
        cy="31.5"
        r="26"
        stroke="#f6dfa0"
        strokeOpacity="0.32"
        strokeWidth="0.9"
        strokeDasharray="1 4.6"
        strokeLinecap="round"
      />

      {/* Follow-up flight trail */}
      <path
        className="ae-logo-trail"
        d="M10.5 42.5c6 8.5 20 10.8 32.5 5.8"
        stroke={`url(#${id("trail")})`}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeDasharray="1.6 4.8"
      />
      <circle cx="11" cy="42.2" r="1.6" fill="#f6dfa0" />
      <circle cx="7.8" cy="37.8" r="0.9" fill="#f6dfa0" opacity="0.75" />
      <circle cx="9.2" cy="33.2" r="0.65" fill="#fffdfa" opacity="0.45" />

      {/* Sculpted origami paper plane */}
      <g className="ae-logo-plane" filter={`url(#${id("planeShadow")})`}>
        <path d="M51.4 10.6 11.8 25.9 31.3 35.2Z" fill={`url(#${id("wingA")})`} />
        <path d="M51.4 10.6 31.3 35.2 37.9 49.8Z" fill={`url(#${id("wingB")})`} />
        <path d="M51.4 10.6 33.6 31.7 37.9 49.8Z" fill="#c85527" opacity="0.35" />
      </g>
      <path
        d="M51.4 10.6 31.3 35.2"
        stroke="#fffdfa"
        strokeOpacity="0.7"
        strokeWidth="0.8"
      />
      <path
        d="M51.4 10.6 11.8 25.9"
        stroke="#ffffff"
        strokeOpacity="0.5"
        strokeWidth="0.7"
      />

      {/* Warm sparkle + corner glint */}
      <path
        d="M13.8 16.4c.35 1.8.85 2.3 2.65 2.65-1.8.35-2.3.85-2.65 2.65-.35-1.8-.85-2.3-2.65-2.65 1.8-.35 2.3-.85 2.65-2.65Z"
        fill="#f6dfa0"
        opacity="0.9"
      />
      <circle cx="49.4" cy="54" r="1.1" fill="#9dbb84" opacity="0.85" />

      {/* Periodic sweep of light across the enamel */}
      <g clipPath={`url(#${id("clip")})`}>
        <g transform="skewX(-18)">
          <rect
            className="ae-logo-sheen"
            x="-28"
            y="3.5"
            width="14"
            height="56"
            fill="#fffdfa"
            opacity="0.14"
          />
        </g>
      </g>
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
