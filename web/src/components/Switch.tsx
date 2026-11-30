/**
 * Switch — a sliding toggle used for the few boolean settings in the UI.
 *
 * Built from a real `<input type="checkbox" role="switch">` so keyboard, screen
 * readers, and form semantics work without extra JavaScript; the visual track and
 * knob are pure CSS siblings of that input.
 */

import type { ReactNode } from "react";

type Props = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  title?: string;
  disabled?: boolean;
};

export function Switch({ checked, onChange, label, title, disabled }: Props) {
  return (
    <label
      className={`switch${disabled ? " switch-disabled" : ""}`}
      title={title}
    >
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" aria-hidden>
        <span className="switch-knob" />
      </span>
      {label !== undefined && <span className="switch-label">{label}</span>}
    </label>
  );
}
