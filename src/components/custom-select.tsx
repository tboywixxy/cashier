"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export function CustomSelect({
  label,
  name,
  options,
  defaultValue,
  required = true,
  onValueChange,
}: {
  label: string;
  name: string;
  options: { value: string; label: string }[];
  defaultValue?: string;
  required?: boolean;
  onValueChange?: (value: string) => void;
}) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue ?? "");
  const selectedIndex = options.findIndex((option) => option.value === value);
  const [activeIndex, setActiveIndex] = useState(Math.max(selectedIndex, 0));

  useEffect(() => {
    if (!required) return;
    const form = rootRef.current?.closest("form");
    if (!form) return;
    const checkSelection = (event: Event) => {
      if (event.defaultPrevented || value) return;
      event.preventDefault();
      setOpen(true);
      triggerRef.current?.focus();
    };
    form.addEventListener("submit", checkSelection);
    return () => form.removeEventListener("submit", checkSelection);
  }, [required, value]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  const choose = (index: number) => {
    setValue(options[index].value);
    onValueChange?.(options[index].value);
    setActiveIndex(index);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="field custom-select" ref={rootRef}>
      <label id={`${id}-label`} htmlFor={`${id}-trigger`}>
        {label}
      </label>
      <input type="hidden" name={name} value={value} data-confirm-label={options[selectedIndex]?.label ?? ""} />
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        className={`select-trigger${open ? " is-open" : ""}`}
        role="combobox"
        aria-labelledby={`${id}-label`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={
          open && options.length ? `${id}-option-${activeIndex}` : undefined
        }
        disabled={!options.length}
        onClick={() => {
          setActiveIndex(Math.max(selectedIndex, 0));
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (!options.length) return;
          if (event.key === "Escape") {
            setOpen(false);
            return;
          }
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
            setActiveIndex((current) =>
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? options.length - 1
                  : event.key === "ArrowDown"
                    ? (current + 1) % options.length
                    : (current - 1 + options.length) % options.length,
            );
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (open) choose(activeIndex);
            else setOpen(true);
          } else if (event.key.length === 1 && /\S/.test(event.key)) {
            const match = options.findIndex((option) =>
              option.label.toLowerCase().startsWith(event.key.toLowerCase()),
            );
            if (match >= 0) {
              setOpen(true);
              setActiveIndex(match);
            }
          }
        }}
      >
        <span className={selectedIndex < 0 ? "select-placeholder" : ""}>
          {selectedIndex < 0
            ? "Choose an option"
            : options[selectedIndex].label}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open && (
        <div
          id={`${id}-list`}
          className="select-menu"
          role="listbox"
          aria-labelledby={`${id}-label`}
        >
          {options.map((option, index) => (
            <button
              key={option.value}
              id={`${id}-option-${index}`}
              type="button"
              role="option"
              aria-selected={value === option.value}
              className={`select-option${index === activeIndex ? " is-active" : ""}`}
              tabIndex={-1}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              {value === option.value && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
