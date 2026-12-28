import { Building2, House, Menu, Sparkles, Telescope } from "lucide-react";
import { Glyph } from "./Glyph.js";

type NavTarget = {
  label: string;
  path: string;
  icon: typeof House;
  match: (pathname: string) => boolean;
};

const SECTIONS: NavTarget[] = [
  { label: "Home", path: "/feed", icon: House, match: (p) => p === "/feed" },
  { label: "Research", path: "/workspace", icon: Sparkles, match: (p) => p === "/workspace" || p === "/" },
  { label: "Companies", path: "/companies", icon: Building2, match: (p) => p === "/companies" },
  { label: "Lead Finder", path: "/lead-finder", icon: Telescope, match: (p) => p === "/lead-finder" }
];

/**
 * Mobile navigation dock shown on every workspace page. Home opens the Company
 * Feed; Menu opens the full workspace sidebar for the remaining sections.
 */
export function MobileBottomNav({
  pathname,
  navigate,
  onOpenMenu
}: {
  pathname: string;
  navigate: (path: string, state?: any) => void;
  onOpenMenu: () => void;
}) {
  const onHomeOrSection = SECTIONS.some((item) => item.match(pathname));

  return (
    <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
      {SECTIONS.map((item) => {
        const Icon = item.icon;
        const active = item.match(pathname);
        return (
          <button
            key={item.path}
            type="button"
            className={`mobile-bottom-item ${active ? "is-active" : ""}`}
            onClick={() => navigate(item.path)}
            aria-current={active ? "page" : undefined}
          >
            <span className="mobile-bottom-icon"><Glyph icon={Icon} size={19} strokeWidth={2} /></span>
            <span>{item.label}</span>
          </button>
        );
      })}
      <button
        type="button"
        className={`mobile-bottom-item is-menu ${onHomeOrSection ? "" : "is-active"}`}
        onClick={onOpenMenu}
        aria-label="Open workspace navigation"
      >
        <span className="mobile-bottom-icon"><Glyph icon={Menu} size={20} strokeWidth={2.1} /></span>
        <span>Menu</span>
      </button>
    </nav>
  );
}
