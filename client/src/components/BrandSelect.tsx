import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export type BrandSelectOption = {
  value: string;
  label: ReactNode;
  /** Plain text used for keyboard type-ahead when label is not a string. */
  text?: string;
  disabled?: boolean;
};

type BrandSelectProps = {
  value: string;
  onChange: (value: string) => void;
  options: BrandSelectOption[];
  id?: string;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** Preferred minimum width for the floating option list. */
  menuMinWidth?: number;
  menuAlign?: "left" | "right";
  maxMenuHeight?: number;
};

/**
 * Branded listbox replacement for native <select>.
 *
 * Native option popups use the operating system's blue selection highlight,
 * which clashes with the sage/cream ApplyEmail palette. This keeps the same
 * accessible combobox/listbox semantics (keyboard, type-ahead, outside click,
 * disabled items) but paints hover, selected and check states in brand pine
 * and warm cream. The menu portals to body so it is never clipped by cards.
 */
export function BrandSelect({
  value,
  onChange,
  options,
  id,
  className = "",
  style,
  placeholder = "Select an option",
  disabled = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  menuMinWidth = 224,
  menuAlign = "left",
  maxMenuHeight = 288
}: BrandSelectProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const listboxId = `brand-select-${uid}`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const typeaheadRef = useRef({ timer: 0, query: "" });
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  function enabledIndexes() {
    return options.reduce<number[]>((result, option, index) => {
      if (!option.disabled) result.push(index);
      return result;
    }, []);
  }

  function computePosition(measuredHeight?: number) {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.min(
      Math.max(rect.width, menuMinWidth),
      Math.max(140, viewportWidth - 16)
    );
    let left = menuAlign === "right" ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(left, viewportWidth - width - 8));
    const limit = Math.min(maxMenuHeight, Math.max(140, viewportHeight - 16));
    const estimated = Math.min(
      measuredHeight ?? options.length * 38 + 14,
      limit
    );
    const spaceBelow = viewportHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const shouldOpenAbove = spaceBelow < estimated && spaceAbove > spaceBelow;
    const top = shouldOpenAbove
      ? Math.max(8, rect.top - estimated - 6)
      : Math.min(rect.bottom + 6, viewportHeight - estimated - 8);
    return {
      next: { top, left, width, maxHeight: limit },
      shouldOpenAbove
    };
  }

  function positionMenu(measuredHeight?: number) {
    const result = computePosition(measuredHeight);
    if (!result) return;
    setPos(result.next);
    setAbove(result.shouldOpenAbove);
  }

  function openMenu(prefer: "selected" | "first" | "last" = "selected") {
    if (disabled) return;
    const enabled = enabledIndexes();
    if (enabled.length === 0) return;
    let initial = selectedIndex >= 0 && !options[selectedIndex]?.disabled
      ? selectedIndex
      : enabled[0]!;
    if (prefer === "first") initial = enabled[0]!;
    if (prefer === "last") initial = enabled[enabled.length - 1]!;
    if (!open) positionMenu();
    setActiveIndex(initial);
    setOpen(true);
  }

  function closeMenu(restoreFocus = false) {
    setOpen(false);
    setPos(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }

  function choose(nextValue: string) {
    closeMenu(true);
    if (nextValue !== value) onChange(nextValue);
  }

  function moveActive(direction: 1 | -1) {
    const enabled = enabledIndexes();
    if (enabled.length === 0) return;
    const currentPos = enabled.indexOf(activeIndex);
    const nextPos = currentPos === -1
      ? direction === 1 ? 0 : enabled.length - 1
      : (currentPos + direction + enabled.length) % enabled.length;
    setActiveIndex(enabled[nextPos]!);
  }

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
      setPos(null);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const measured = menu
      ? Math.min(menu.scrollHeight + 2, Math.max(140, window.innerHeight - 16))
      : undefined;
    positionMenu(measured);
    const handleViewportChange = (event: Event) => {
      if (event.type === "scroll") {
        const target = event.target;
        if (target instanceof Node && menuRef.current?.contains(target)) return;
      }
      const currentMenu = menuRef.current;
      const height = currentMenu
        ? Math.min(currentMenu.scrollHeight + 2, Math.max(140, window.innerHeight - 16))
        : undefined;
      positionMenu(height);
    };
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    if (disabled) closeMenu();
  }, [disabled, open]);

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const key = event.key;
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault();
        event.stopPropagation();
        openMenu(key === "ArrowUp" ? "last" : "selected");
      }
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      moveActive(1);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      moveActive(-1);
    } else if (key === "Home") {
      event.preventDefault();
      const enabled = enabledIndexes();
      if (enabled.length > 0) setActiveIndex(enabled[0]!);
    } else if (key === "End") {
      event.preventDefault();
      const enabled = enabledIndexes();
      if (enabled.length > 0) setActiveIndex(enabled[enabled.length - 1]!);
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      event.stopPropagation();
      const option = options[activeIndex];
      if (option && !option.disabled) choose(option.value);
    } else if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    } else if (key === "Tab") {
      closeMenu();
    } else if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const query = `${typeaheadRef.current.query}${key.toLowerCase()}`;
      typeaheadRef.current.query = query;
      window.clearTimeout(typeaheadRef.current.timer);
      typeaheadRef.current.timer = window.setTimeout(() => {
        typeaheadRef.current.query = "";
      }, 550);
      const match = options.findIndex((option, index) => {
        if (option.disabled) return false;
        const text = option.text ?? (typeof option.label === "string" ? option.label : "");
        return index !== activeIndex && text.toLowerCase().startsWith(query);
      });
      const fallback = options.findIndex((option) => {
        if (option.disabled) return false;
        const text = option.text ?? (typeof option.label === "string" ? option.label : "");
        return text.toLowerCase().startsWith(query);
      });
      const target = match >= 0 ? match : fallback;
      if (target >= 0) setActiveIndex(target);
    }
  }

  const activeOption = open ? options[activeIndex] : undefined;
  const listbox = open && pos
    ? createPortal(
        <div
          ref={menuRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          aria-activedescendant={
            activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
          }
          className={`brand-select-menu ${above ? "is-above" : ""}`}
          style={{
            top: pos.top,
            left: pos.left,
            width: pos.width,
            maxHeight: pos.maxHeight
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => event.stopPropagation()}
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            const active = index === activeIndex;
            return (
              <div
                key={option.value || `option-${index}`}
                id={`${listboxId}-option-${index}`}
                role="option"
                aria-selected={selected}
                aria-disabled={option.disabled || undefined}
                className={`brand-select-option ${selected ? "is-selected" : ""} ${active ? "is-active" : ""}`}
                onMouseEnter={() => {
                  if (!option.disabled) setActiveIndex(index);
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (option.disabled) return;
                  choose(option.value);
                }}
              >
                <span className="brand-select-option-label">{option.label}</span>
                <span className="brand-select-option-check" aria-hidden="true">
                  {selected && <Check size={14} strokeWidth={2.8} />}
                </span>
              </div>
            );
          })}
        </div>,
        document.body
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && activeOption && activeIndex >= 0
            ? `${listboxId}-option-${activeIndex}`
            : undefined
        }
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        className={`brand-select-trigger ${open ? "is-open" : ""} ${className}`}
        style={style}
        onClick={(event) => {
          event.stopPropagation();
          if (disabled) return;
          if (open) closeMenu();
          else openMenu();
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="brand-select-value">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="brand-select-chevron" aria-hidden="true">
          <ChevronDown size={15} strokeWidth={2.2} />
        </span>
      </button>
      {listbox}
    </>
  );
}
