"use client";

import { useEffect, useState } from "react";

/**
 * A whole-number field that can be emptied and retyped: page number, font size.
 *
 * The text being typed is kept apart from the value. A field bound directly to the
 * value fights the person typing: an empty field is not a valid value, so the old
 * number comes straight back, and a value that is clamped on every key turns "24"
 * into "44" when the minimum is 4. Here anything can be typed; the value changes as
 * soon as the text is a number within the limits, and the field shows the current
 * value again when it is left.
 */
export function DraftNumberInput({ value, min, max, label, title, className, onChange }: { value: number; min: number; max: number; label: string; title?: string; className?: string; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={label}
      title={title}
      value={draft}
      className={className}
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        const text = event.target.value.replace(/\D/g, "").slice(0, 6);
        setDraft(text);
        const number = Number(text);
        if (text && number >= min && number <= max) {
          onChange(number);
        }
      }}
      onBlur={() => setDraft(String(value))}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
      }}
    />
  );
}
