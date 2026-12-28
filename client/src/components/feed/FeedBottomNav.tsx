import { Building2, Menu, Newspaper, Sparkles, Telescope } from "lucide-react";
import { Glyph } from "../Glyph.js";

type BottomNavItem = {
  label: string;
  path: string;
  icon: typeof Menu;
  active?: boolean;
};

const SECTIONS: BottomNavItem[] = [
  { label: "Feed", path: "/feed", icon: Newspaper, active: true },
  { label: "Research", path: "/workspace", icon: Sparkles },
  { label: "Companies", path: "/companies", icon: Building2 },
  { label: "Lead Finder", path: "/lead-finder", icon: Telescope }
];

/**
 * Mobile-only bottom bar for the fullscreen feed. Keeps the workspace sidebar
 * one tap away (Menu) alongside the sections people switch to most often,
 * without pinning the desktop sidebar beside the feed.
 */
export function FeedBottomNav({
  navigate,
  onOpenMenu,
  hidden = false
}: {
  navigate: (path: string) => void;
  onOpenMenu: () => void;
  hidden?: boolean;
}) {
  if (hidden) return null;

  return (
    <nav className="feed-bottom-nav" aria-label="Mobile feed navigation">
      <button
        type="button"
        className="feed-bottom-item is-menu"
        onClick={onOpenMenu}
        aria-label="Open workspace navigation"
      >
        <span className="feed-bottom-icon"><Glyph icon={Menu} size={19} strokeWidth={2.1} /></span>
        <span>Menu</span>
      </button>
      {SECTIONS.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.path}
            type="button"
            className={`feed-bottom-item ${item.active ? "is-active" : ""}`}
            onClick={() => navigate(item.path)}
            aria-current={item.active ? "page" : undefined}
          >
            <span className="feed-bottom-icon"><Glyph icon={Icon} size={18} strokeWidth={2} /></span>
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
