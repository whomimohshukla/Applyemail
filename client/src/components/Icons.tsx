export function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[18px]">
      <path fill="#4285f4" d="M21.6 12.23c0-.72-.06-1.42-.18-2.1H12v3.97h5.38a4.6 4.6 0 0 1-2 3.02v2.52h3.24c1.9-1.75 2.98-4.33 2.98-7.41Z" />
      <path fill="#34a853" d="M12 22c2.7 0 4.97-.9 6.62-2.36l-3.24-2.52c-.9.6-2.04.95-3.38.95-2.6 0-4.8-1.75-5.58-4.1H3.08v2.6A10 10 0 0 0 12 22Z" />
      <path fill="#fbbc05" d="M6.42 13.97a6 6 0 0 1 0-3.94v-2.6H3.08a10 10 0 0 0 0 9.14l3.34-2.6Z" />
      <path fill="#ea4335" d="M12 5.93c1.47 0 2.79.5 3.82 1.52l2.87-2.87C16.96 2.97 14.7 2 12 2a10 10 0 0 0-8.92 5.43l3.34 2.6c.78-2.35 2.98-4.1 5.58-4.1Z" />
    </svg>
  );
}

export function LinkedInIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[18px]" style={{ color: "#0a66c2" }}>
      <path fill="#0a66c2" d="M20.45 2H3.55C2.69 2 2 2.68 2 3.52v16.96c0 .84.69 1.52 1.55 1.52h16.9c.86 0 1.55-.68 1.55-1.52V3.52c0-.84-.69-1.52-1.55-1.52ZM7.93 18.9H4.96V9.34h2.97v9.56ZM6.45 8.03a1.72 1.72 0 1 1 0-3.44 1.72 1.72 0 0 1 0 3.44Zm12.57 10.87h-2.96v-4.65c0-1.11-.02-2.54-1.55-2.54-1.55 0-1.79 1.2-1.79 2.46v4.73H9.76V9.34h2.84v1.3h.04c.4-.75 1.36-1.55 2.8-1.55 3 0 3.58 1.97 3.58 4.53v5.28Z" />
    </svg>
  );
}

export function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[18px]" style={{ color: "#181717" }}>
      <path fill="#181717" d="M12 .5C5.73.5.5 5.73.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2.18c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.19a11.03 11.03 0 0 1 5.8 0c2.2-1.5 3.17-1.19 3.17-1.19.63 1.59.23 2.76.12 3.05.74.81 1.18 1.84 1.18 3.1 0 4.43-2.69 5.4-5.25 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
    </svg>
  );
}

export function XIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[18px]" style={{ color: "#0f0f0f" }}>
      <path fill="#0f0f0f" d="M18.9 2H22l-6.77 7.74L23.2 22h-6.23l-4.88-6.38L6.5 22H3.38l7.24-8.28L2.4 2h6.39l4.41 5.83L18.9 2Zm-1.09 17.8h1.72L7.8 3.8H5.96L17.8 19.8Z" />
    </svg>
  );
}

/** Official Gmail mark — multicolour envelope, safe on any background. */
export function GmailIcon({ className = "size-[18px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 49.4 37.1" aria-hidden="true" className={className}>
      <path fill="#4285f4" d="M3.4 37.1h7.8V17.4L0 9.2v24.5c0 1.9 1.5 3.4 3.4 3.4Z" />
      <path fill="#34a853" d="M38.2 37.1h7.8c1.9 0 3.4-1.5 3.4-3.4V9.2l-11.2 8.2v19.7Z" />
      <path fill="#fbbc04" d="M38.2 3.4v14l11.2-8.2V5.1c0-4.2-4.8-6.6-8.2-4.1l-3 2.4Z" />
      <path fill="#ea4335" d="M11.2 17.4v-14L24.7 13l13.5-9.6v14L24.7 27 11.2 17.4Z" />
      <path fill="#ca1711" d="M0 5.1v4.1l11.2 8.2v-14L8.2 1C4.8-1.5 0 .9 0 5.1Z" />
    </svg>
  );
}

/** Y Combinator mark, in the original orange. */
export function YCombinatorIcon({ className = "size-[14px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <rect width="24" height="24" rx="4" fill="#d56536" />
      <path fill="#fff" d="M10.86 13.34 6.9 5.8h2.34l2.4 4.93c.15.31.27.6.36.88h.03c.1-.3.22-.6.37-.9l2.44-4.91h2.3l-4.06 7.54v4.86h-2.2v-4.86Z" />
    </svg>
  );
}

export function FacebookIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[18px]" style={{ color: "#1877f2" }}>
      <path fill="#1877f2" d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.96h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
    </svg>
  );
}

export function ArrowRight({ className = "" }: { className?: string }) {
  return <svg className={className} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.3 8h9.4M8.8 4.1 12.7 8l-3.9 3.9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function ArrowDown() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v9m-4-4 4 4 4-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function ArrowUp() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 13V4m-4 4 4-4 4-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function ArrowUpRight() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.2 11.8 11.8 4.2M5 4.2h6.8V11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function LockIcon() {
  return <svg className="mt-0.5 size-4 shrink-0 text-neutral-700" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.2" /><path d="M5.2 7V4.8a2.8 2.8 0 0 1 5.6 0V7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>;
}

export function ShieldIcon() {
  return <svg className="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.8 13 3.7v3.6c0 3.1-2.1 5.7-5 6.9-2.9-1.2-5-3.8-5-6.9V3.7l5-1.9Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /><path d="m5.8 7.8 1.5 1.5 3-3.1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function GlobeIcon() {
  return <svg className="size-4" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" /><path d="M3.6 9h16.8M3.6 15h16.8M12 3c2.3 2.5 3.5 5.5 3.5 9s-1.2 6.5-3.5 9c-2.3-2.5-3.5-5.5-3.5-9s1.2-6.5 3.5-9Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
}

export function PhoneIcon() {
  return <svg className="size-4" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.6 3.5h2.8l1.4 3.5-2 1.3a12 12 0 0 0 6.9 6.9l1.3-2 3.5 1.4v2.8a2.6 2.6 0 0 1-2.8 2.6C10.4 19.4 4.6 13.6 4 6.3a2.6 2.6 0 0 1 2.6-2.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>;
}

export function MapPinIcon() {
  return <svg className="size-4" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><circle cx="12" cy="10" r="2.5" stroke="currentColor" strokeWidth="1.5" /></svg>;
}

export function MailIcon() {
  return <svg className="size-4" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.5" /><path d="m4 7 8 6 8-6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** Small badge-style brand icons used inline next to names */
export function BrandIcon({ kind }: { kind: "linkedin" | "github" | "x" | "facebook" }) {
  const size = 16;
  const fills: Record<string, string> = {
    linkedin: "currentColor",
    github: "currentColor",
    x: "currentColor",
    facebook: "currentColor"
  };
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-current/20 bg-white/60"
    >
      {kind === "linkedin" && (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={fills.linkedin} aria-hidden="true">
          <path fill="#0a66c2" d="M20.45 2H3.55C2.69 2 2 2.68 2 3.52v16.96c0 .84.69 1.52 1.55 1.52h16.9c.86 0 1.55-.68 1.55-1.52V3.52c0-.84-.69-1.52-1.55-1.52ZM7.93 18.9H4.96V9.34h2.97v9.56ZM6.45 8.03a1.72 1.72 0 1 1 0-3.44 1.72 1.72 0 0 1 0 3.44Zm12.57 10.87h-2.96v-4.65c0-1.11-.02-2.54-1.55-2.54-1.55 0-1.79 1.2-1.79 2.46v4.73H9.76V9.34h2.84v1.3h.04c.4-.75 1.36-1.55 2.8-1.55 3 0 3.58 1.97 3.58 4.53v5.28Z" />
        </svg>
      )}
      {kind === "github" && (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={fills.github} aria-hidden="true">
          <path fill="#181717" d="M12 .5C5.73.5.5 5.73.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2.18c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.19a11.03 11.03 0 0 1 5.8 0c2.2-1.5 3.17-1.19 3.17-1.19.63 1.59.23 2.76.12 3.05.74.81 1.18 1.84 1.18 3.1 0 4.43-2.69 5.4-5.25 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
        </svg>
      )}
      {kind === "x" && (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={fills.x} aria-hidden="true">
          <path fill="#0f0f0f" d="M18.9 2H22l-6.77 7.74L23.2 22h-6.23l-4.88-6.38L6.5 22H3.38l7.24-8.28L2.4 2h6.39l4.41 5.83L18.9 2Zm-1.09 17.8h1.72L7.8 3.8H5.96L17.8 19.8Z" />
        </svg>
      )}
      {kind === "facebook" && (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={fills.facebook} aria-hidden="true">
          <path fill="#1877f2" d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.96h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
        </svg>
      )}
    </span>
  );
}
