import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Send, type LucideIcon } from "lucide-react";

const DEFAULT_STEPS = [
  "Preparing your message",
  "Attaching your resume",
  "Sending from your Gmail",
  "Scheduling the follow-up"
];

/**
 * Sending state built around the original ApplyEmail envelope mark: a cream
 * letter lifts out of the sage V-fold envelope while the apricot paper plane
 * carries it up a dashed flight trail. Pine, emerald, cream and apricot with
 * soft halos, ripples and sparks — one compact card that owns the screen
 * until the request settles.
 */
export function SendingOverlay({
  open,
  title = "Sending your email",
  subtitle,
  steps = DEFAULT_STEPS,
  eyebrow = "SENDING",
  icon: Icon = Send,
  stepIntervalMs = 1100,
  footnote = "Keep this tab open — this usually takes a few seconds."
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
  steps?: string[];
  eyebrow?: string;
  icon?: LucideIcon;
  stepIntervalMs?: number;
  footnote?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gid = (name: string) => `sending-${name}-${uid}`;
  const gradient = (name: string) => `url(#${gid(name)})`;

  const [stage, setStage] = useState(0);
  const stepLabels = steps.length > 0 ? steps : DEFAULT_STEPS;
  const stepCount = stepLabels.length;
  const activeStep = Math.min(stage, stepCount - 1);

  useEffect(() => {
    if (!open) {
      setStage(0);
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setInterval(() => {
      setStage((current) => Math.min(current + 1, stepCount - 1));
    }, stepIntervalMs);
    return () => {
      window.clearInterval(timer);
      document.body.style.overflow = previous;
    };
  }, [open, stepCount, stepIntervalMs]);

  if (!open) return null;

  const progress = Math.round(((activeStep + 1) / stepCount) * 100);
  const stepLabel = stepLabels[activeStep] ?? DEFAULT_STEPS[0] ?? "";

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto px-4 py-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title}
    >
      <div
        className="sending-backdrop absolute inset-0 bg-[#08140c]/82 backdrop-blur-[10px]"
        aria-hidden="true"
      />

      <div className="sending-panel relative my-auto w-full max-w-[420px] overflow-hidden rounded-[30px] border border-white/10 bg-[#132619] text-white shadow-[0_50px_130px_-40px_rgba(0,0,0,0.95)]">
        {/* Ambient stage light */}
        <div
          className="pointer-events-none absolute -left-24 -top-24 size-64 rounded-full bg-[#4f824c]/30 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-32 -right-20 size-64 rounded-full bg-[#ef8556]/20 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[#f6dfa0]/60 to-transparent"
          aria-hidden="true"
        />

        <div className="relative flex flex-col items-center px-6 pb-7 pt-8 text-center sm:px-9 sm:pb-8 sm:pt-9">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.22em] text-[#cfe0bf]">
            <span className="size-1.5 animate-pulse rounded-full bg-[#f6dfa0]" />
            {eyebrow}
          </span>

          {/* Email-flight scene: envelope, lifting letter, paper plane */}
          <div
            className="sending-stage relative mt-5 grid h-[174px] w-full max-w-[250px] place-items-center"
            aria-hidden="true"
          >
            <span className="sending-halo" />
            <span className="sending-ring sending-ring-1" />
            <span className="sending-ring sending-ring-2" />
            <span className="sending-dash-ring" />

            <svg
              className="sending-scene relative h-full w-full overflow-visible"
              viewBox="0 0 250 180"
              fill="none"
            >
              <defs>
                <linearGradient
                  id={gid("envBack")}
                  x1="58"
                  y1="96"
                  x2="192"
                  y2="168"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#f8f0e0" />
                  <stop offset="1" stopColor="#e7dcc7" />
                </linearGradient>
                <linearGradient
                  id={gid("envFront")}
                  x1="58"
                  y1="104"
                  x2="192"
                  y2="168"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#fffdf8" />
                  <stop offset="1" stopColor="#efe4d0" />
                </linearGradient>
                <linearGradient
                  id={gid("letter")}
                  x1="78"
                  y1="48"
                  x2="172"
                  y2="140"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#ffffff" />
                  <stop offset="1" stopColor="#f7f0e2" />
                </linearGradient>
                <linearGradient
                  id={gid("planeLight")}
                  x1="178"
                  y1="42"
                  x2="210"
                  y2="70"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#ffd8b0" />
                  <stop offset="1" stopColor="#f79a63" />
                </linearGradient>
                <linearGradient
                  id={gid("planeDark")}
                  x1="196"
                  y1="46"
                  x2="204"
                  y2="70"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#f79a63" />
                  <stop offset="1" stopColor="#d55d2c" />
                </linearGradient>
                <linearGradient
                  id={gid("trail")}
                  x1="184"
                  y1="104"
                  x2="204"
                  y2="50"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#f6dfa0" stopOpacity="0.1" />
                  <stop offset="0.5" stopColor="#f6dfa0" stopOpacity="0.85" />
                  <stop offset="1" stopColor="#ef8556" stopOpacity="0.9" />
                </linearGradient>
                <filter
                  id={gid("envShadow")}
                  x="30"
                  y="70"
                  width="190"
                  height="140"
                  filterUnits="userSpaceOnUse"
                  colorInterpolationFilters="sRGB"
                >
                  <feDropShadow
                    dx="0"
                    dy="10"
                    stdDeviation="9"
                    floodColor="#06130a"
                    floodOpacity="0.55"
                  />
                </filter>
                <filter
                  id={gid("planeGlow")}
                  x="160"
                  y="20"
                  width="90"
                  height="90"
                  filterUnits="userSpaceOnUse"
                  colorInterpolationFilters="sRGB"
                >
                  <feDropShadow
                    dx="0"
                    dy="4"
                    stdDeviation="5"
                    floodColor="#ef8556"
                    floodOpacity="0.55"
                  />
                </filter>
              </defs>

              {/* Flight trail + original apricot paper plane */}
              <path
                className="sending-trail"
                d="M184 104 C 196 86, 199 68, 204 50"
                stroke={gradient("trail")}
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <g className="sending-plane" filter={gradient("planeGlow")}>
                <path d="M210 42 L178 54 L197 58 Z" fill={gradient("planeLight")} />
                <path d="M210 42 L197 58 L202 69 Z" fill={gradient("planeDark")} />
              </g>

              {/* Original envelope mark: cream body, sage V fold, lifting letter */}
              <g className="sending-envelope" filter={gradient("envShadow")}>
                <rect
                  x="58"
                  y="96"
                  width="134"
                  height="72"
                  rx="14"
                  fill={gradient("envBack")}
                />
                <rect x="66" y="98" width="118" height="7" rx="3.5" fill="#8b7a5a" opacity="0.18" />

                <g className="sending-letter">
                  <rect
                    x="78"
                    y="48"
                    width="94"
                    height="92"
                    rx="10"
                    fill={gradient("letter")}
                    stroke="#e7dcc8"
                  />
                  <circle cx="93" cy="67" r="5" fill="#8fae78" />
                  <path
                    d="M90.6 67.2 92.2 68.8 95.4 65.4"
                    stroke="#fffdfa"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <rect x="104" y="62" width="40" height="5" rx="2.5" fill="#c2d6b2" />
                  <rect x="104" y="72" width="24" height="3.5" rx="1.75" fill="#e7dcc8" />
                  <rect
                    x="146"
                    y="57"
                    width="17"
                    height="17"
                    rx="4"
                    fill="#fbeee0"
                    stroke="#e6cfae"
                  />
                  <path d="M154.5 60.5 149.5 66.5 154.5 64 Z" fill="#ef8556" />
                  <path d="M154.5 60.5 154.5 64 157.5 68 Z" fill="#d9703f" />
                  <path
                    d="M88 88 H162"
                    stroke="#eee6d6"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                  <rect x="88" y="98" width="68" height="4.5" rx="2.25" fill="#d8d0bf" />
                  <rect x="88" y="109" width="54" height="4.5" rx="2.25" fill="#e7dfd0" />
                  <rect x="88" y="120" width="62" height="4.5" rx="2.25" fill="#e7dfd0" />
                  <rect
                    x="88"
                    y="131"
                    width="28"
                    height="4.5"
                    rx="2.25"
                    fill="#ef8556"
                    opacity="0.75"
                  />
                </g>

                <path
                  d="M58 104 L125 139 L192 104 L192 155 Q192 168 180 168 L70 168 Q58 168 58 155 Z"
                  fill={gradient("envFront")}
                  stroke="#e8ddc9"
                />
                <path
                  d="M60 105 L125 139.5 L190 105"
                  stroke="#8fae78"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            </svg>

            <span className="sending-spark sending-spark-a" />
            <span className="sending-spark sending-spark-b" />
            <span className="sending-spark sending-spark-c" />

            <span className="sending-icon-badge absolute bottom-0.5 right-1.5 grid size-9 place-items-center rounded-full border border-[#f6dfa0]/40 bg-gradient-to-br from-[#5c9352] to-[#1c3a23] text-[#fff4d8] shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)]">
              <Icon size={15} strokeWidth={2.3} />
            </span>
          </div>

          <h2 className="mt-5 text-balance text-[23px] font-semibold leading-[1.15] tracking-[-0.035em] text-[#fffdfa] sm:text-[26px]">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-2 max-w-[320px] text-[12px] leading-5 text-[#d7e2cb]/70 sm:text-[12.5px]">
              {subtitle}
            </p>
          )}

          <div className="mt-7 w-full">
            <div className="flex items-center justify-between px-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.16em] text-[#c3d8b0]/60">
              <span>
                Step {activeStep + 1} of {stepCount}
              </span>
              <span className="tabular-nums text-[#f6dfa0]/85">{progress}%</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
              <span
                className="sending-progress block h-full rounded-full bg-gradient-to-r from-[#73a55e] via-[#f0d89a] to-[#ef8a5c]"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p
              key={activeStep}
              className="sending-step mt-3 flex min-h-[20px] items-center justify-center gap-2 text-[12.5px] font-medium text-[#e8f0df]"
            >
              <span className="sending-step-dot size-1.5 shrink-0 rounded-full bg-[#f6dfa0]" />
              {stepLabel}
            </p>
          </div>

          <p className="mt-5 text-[10.5px] leading-4 text-white/40">{footnote}</p>
        </div>
      </div>
    </div>,
    document.body
  );
}
