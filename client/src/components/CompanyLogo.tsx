import { useEffect, useMemo, useState } from "react";

function hostOf(website?: string | null) {
  if (!website) return null;
  try {
    const url = new URL(website.startsWith("http") ? website : `https://${website}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function websiteHref(website?: string | null) {
  if (!website) return null;
  const value = website.trim();
  if (!value) return null;
  try {
    const url = new URL(value.startsWith("http") ? value : `https://${value}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Serve remote company logos through wsrv.nl, a free image cache/resize
 * service backed by Cloudflare's global CDN. It converts favicons and model
 * logos to small WebP images cached at 300+ edge locations, avoiding slow
 * third-party image hosts and repeated origin fetches.
 */
export function companyLogoCdnUrl(source: string): string {
  if (source.startsWith("data:") || source.startsWith("blob:")) return source;
  const normalized = source.startsWith("//") ? `https:${source}` : source;
  if (!/^https?:\/\//i.test(normalized)) return normalized;
  return `https://wsrv.nl/?url=${encodeURIComponent(normalized)}&w=128&h=128&fit=contain&output=webp&maxage=604800`;
}

// LinkedIn's own mark is not a company logo. When a lead only has a LinkedIn
// URL (or a LinkedIn-hosted image), show the initials tile instead.
function isLinkedInHost(host: string | null) {
  if (!host) return false;
  const clean = host.replace(/^www\./, "").toLowerCase();
  return clean === "linkedin.com" || clean.endsWith(".linkedin.com") ||
    clean === "licdn.com" || clean.endsWith(".licdn.com");
}

/**
 * Real company logo with graceful fallbacks, all accelerated by the free
 * Cloudflare-backed image CDN:
 * model-provided logo → Google favicon → DuckDuckGo icon → initials tile.
 * Never renders a broken image.
 */
export function CompanyLogo({
  name,
  website,
  logoUrl,
  size = "md",
  className = ""
}: {
  name: string;
  website?: string | null;
  logoUrl?: string | null;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
}) {
  const dimensions = {
    xs: "size-7 rounded-lg text-[10px]",
    sm: "size-9 rounded-lg text-[11px]",
    md: "size-11 rounded-xl text-xs",
    lg: "size-14 rounded-xl text-sm",
    xl: "size-16 rounded-2xl text-base"
  }[size];

  const candidates = useMemo(() => {
    const list: string[] = [];
    if (logoUrl && !isLinkedInHost(hostOf(logoUrl))) list.push(companyLogoCdnUrl(logoUrl));
    const domain = hostOf(website);
    if (domain && !isLinkedInHost(domain)) {
      list.push(companyLogoCdnUrl(`https://www.google.com/s2/favicons?domain=${domain}&sz=128`));
      list.push(companyLogoCdnUrl(`https://icons.duckduckgo.com/ip3/${domain}.ico`));
    }
    return list;
  }, [logoUrl, website]);

  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setIndex(0);
    setLoaded(false);
  }, [logoUrl, website]);

  const src = candidates[index];
  const href = websiteHref(website);
  const tint = useMemo(() => {
    // Deterministic warm-paper tint so tiles never look random or garish.
    const palette = ["#efece1", "#dff3e8", "#f6ece2", "#f4eed6", "#eef0ea"];
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997;
    return palette[hash % palette.length];
  }, [name]);

  const inner = (
    <>
      <span
        className="absolute inset-0 grid place-items-center font-bold tracking-tight text-neutral-700"
        style={{ background: tint }}
      >
        {initialsOf(name)}
      </span>
      {src ? (
        <img
          src={src}
          alt=""
          className={`relative size-full object-contain p-1 transition-opacity duration-200 ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            setIndex((current) => current + 1);
          }}
        />
      ) : null}
    </>
  );

  const baseClass = `${dimensions} relative grid shrink-0 place-items-center overflow-hidden border border-neutral-200 bg-white shadow-sm ${className}`;

  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${name} website`}
        title={`${name} — open website`}
        onClick={(event) => event.stopPropagation()}
        className={`${baseClass} group transition duration-200 hover:-translate-y-0.5 hover:border-[#26a665] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#26a665]/60 focus-visible:ring-offset-1`}
      >
        {inner}
      </a>
    );
  }

  return (
    <span className={baseClass} aria-hidden="true">
      {inner}
    </span>
  );
}

export function companyDomain(website?: string | null) {
  return hostOf(website);
}
