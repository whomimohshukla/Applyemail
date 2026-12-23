import { Check } from "lucide-react";

/**
 * Branded checkbox square (no native blue accent). Used anywhere a toggle is
 * a standalone tick rather than a full list row.
 */
export function BrandCheckbox({
  checked,
  onChange,
  label,
  disabled = false,
  className = ""
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`brand-checkbox ${checked ? "is-checked" : ""} ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="brand-checkbox-box" aria-hidden="true">
        <Check size={13} strokeWidth={3} aria-hidden="true" />
      </span>
    </button>
  );
}

/**
 * Compact branded switch for enabling a section or follow-up automation.
 */
export function BrandSwitch({
  checked,
  onChange,
  label,
  disabled = false,
  className = ""
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`brand-switch ${checked ? "is-checked" : ""} ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="brand-switch-track" aria-hidden="true">
        <span className="brand-switch-thumb" />
      </span>
    </button>
  );
}
