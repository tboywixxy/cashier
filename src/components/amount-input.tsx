"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { InputHTMLAttributes } from "react";
import { cleanAmountInput, formatAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "name" | "value" | "defaultValue" | "onChange" | "max" | "min"> & {
  name: string;
  value?: string;
  defaultValue?: string;
  max?: string;
  min?: string;
  onValueChange?: (value: string) => void;
};

export function AmountInput({ name, value, defaultValue = "", max, min, onValueChange, ...props }: Props) {
  const [internal, setInternal] = useState(defaultValue);
  const raw = value ?? internal;
  const inputRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (caret.current === null || !inputRef.current) return;
    inputRef.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [raw]);

  return <>
    <input
      {...props}
      ref={inputRef}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={formatAmount(raw)}
      pattern="[0-9]{1,3}(,[0-9]{3})*(\.[0-9]{1,2})?"
      onChange={(event) => {
        const position = event.target.selectionStart ?? event.target.value.length;
        let next = cleanAmountInput(event.target.value);
        if (max && next) {
          try { if (cents(next.endsWith(".") ? next.slice(0, -1) : next) > cents(max)) next = max; }
          catch { /* Incomplete decimal input. */ }
        }
        const beforeCaret = cleanAmountInput(event.target.value.slice(0, position)).length;
        const shown = formatAmount(next);
        let index = 0;
        let digits = 0;
        while (index < shown.length && digits < beforeCaret) {
          if (shown[index] !== ",") digits++;
          index++;
        }
        caret.current = index;
        event.currentTarget.value = shown;
        event.currentTarget.setSelectionRange(index, index);
        if (value === undefined) setInternal(next);
        onValueChange?.(next);
      }}
      onBlur={(event) => {
        if (min && raw && !raw.endsWith(".")) {
          try { event.currentTarget.setCustomValidity(cents(raw) < cents(min) ? `Enter at least ${formatAmount(min)}.` : ""); }
          catch { event.currentTarget.setCustomValidity(""); }
        }
        props.onBlur?.(event);
      }}
      onInput={(event) => event.currentTarget.setCustomValidity("")}
    />
    <input type="hidden" name={name} value={raw} disabled={props.disabled} />
  </>;
}
