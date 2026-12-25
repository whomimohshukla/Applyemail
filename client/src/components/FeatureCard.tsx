import { Glyph } from "./Glyph.js";
import type { LucideIcon } from "lucide-react";

export function FeatureCard({
  title,
  description,
  icon
}: {
  title: string;
  description: string;
  icon?: LucideIcon;
}) {
  return (
    <article className="card-glow group relative h-full overflow-hidden p-6 animate-in">
      {icon && (
        <span className="inline-flex size-10 items-center justify-center rounded-xl bg-[#dff5e9] text-[#1e855b] transition group-hover:bg-[#1e855b] group-hover:text-white">
          <Glyph icon={icon} size={18} />
        </span>
      )}
      <h3 className="mt-4 font-display text-lg font-semibold tracking-[-.035em] text-neutral-900">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-neutral-600">{description}</p>
    </article>
  );
}
