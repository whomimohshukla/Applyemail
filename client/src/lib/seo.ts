import { useEffect } from "react";

export const SITE_URL = "https://applyemail.vercel.app";
const SITE_NAME = "ApplyEmail";
const OG_IMAGE = `${SITE_URL}/og-image.jpg`;
const OG_IMAGE_ALT =
  "ApplyEmail landing page showing resume-based company research and personalized Gmail outreach.";

export const HOME_TITLE = "ApplyEmail — Resume-Based Job Search & Personal Outreach";
export const HOME_DESCRIPTION =
  "Turn your resume into a sourced shortlist of companies, find the people who decide, and send personal emails from your Gmail with automatic follow-ups.";

const INDEX_ROBOTS = "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";
const NOINDEX_ROBOTS = "noindex, nofollow";

type RouteSeo = {
  title: string;
  description: string;
  robots: string;
  url: string;
};

const PRIVATE_PAGE_TITLES: Array<[prefix: string, title: string]> = [
  ["/login", "Sign in — ApplyEmail"],
  ["/signup", "Create your account — ApplyEmail"],
  ["/workspace", "Research workspace — ApplyEmail"],
  ["/settings", "Account settings — ApplyEmail"],
  ["/billing", "Billing — ApplyEmail"],
  ["/companies", "Companies — ApplyEmail"],
  ["/feed", "Company Feed — ApplyEmail"],
  ["/lead-finder", "Lead Finder — ApplyEmail"],
  ["/quick-send", "Quick Send — ApplyEmail"],
  ["/campaigns", "Campaigns — ApplyEmail"],
  ["/contacts", "Contacts — ApplyEmail"],
  ["/follow-ups", "Follow-ups — ApplyEmail"],
  ["/sent", "Sent — ApplyEmail"],
  ["/records", "All details — ApplyEmail"]
];

function resolveRouteSeo(pathname: string): RouteSeo {
  const path = pathname === "/" ? "/" : pathname.replace(/\/+$/, "") || "/";

  if (path === "/") {
    return {
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      robots: INDEX_ROBOTS,
      url: `${SITE_URL}/`
    };
  }

  const privatePage = PRIVATE_PAGE_TITLES.find(
    ([prefix]) => path === prefix || path.startsWith(`${prefix}/`)
  );

  return {
    title: privatePage?.[1] ?? `Page not found — ${SITE_NAME}`,
    description: HOME_DESCRIPTION,
    robots: NOINDEX_ROBOTS,
    url: `${SITE_URL}${path}`
  };
}

function setMeta(attribute: "name" | "property", key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.setAttribute("content", content);
}

function setCanonical(href: string) {
  let element = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!element) {
    element = document.createElement("link");
    element.setAttribute("rel", "canonical");
    document.head.appendChild(element);
  }
  element.setAttribute("href", href);
}

export function applyRouteSeo(pathname: string) {
  if (typeof document === "undefined") return;
  const seo = resolveRouteSeo(pathname);

  document.title = seo.title;
  setMeta("name", "description", seo.description);
  setMeta("name", "robots", seo.robots);
  setCanonical(seo.url);

  setMeta("property", "og:site_name", SITE_NAME);
  setMeta("property", "og:locale", "en_US");
  setMeta("property", "og:type", "website");
  setMeta("property", "og:title", seo.title);
  setMeta("property", "og:description", seo.description);
  setMeta("property", "og:url", seo.url);
  setMeta("property", "og:image", OG_IMAGE);
  setMeta("property", "og:image:alt", OG_IMAGE_ALT);

  setMeta("name", "twitter:card", "summary_large_image");
  setMeta("name", "twitter:title", seo.title);
  setMeta("name", "twitter:description", seo.description);
  setMeta("name", "twitter:image", OG_IMAGE);
  setMeta("name", "twitter:image:alt", OG_IMAGE_ALT);
}

export function usePageSeo(pathname: string) {
  useEffect(() => {
    applyRouteSeo(pathname);
  }, [pathname]);
}
