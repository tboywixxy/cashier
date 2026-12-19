"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { InputHTMLAttributes } from "react";
import { formatAmount } from "@/lib/amount-format";
import { amountLimitError, ungroupAmount } from "@/lib/amount-limit.mjs";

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
    inputRef.current?.setCustomValidity(amountLimitError(raw, min, max));
  }, [raw, min, max]);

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
        const next = ungroupAmount(event.target.value);
        event.currentTarget.setCustomValidity(amountLimitError(next, min, max));
        const beforeCaret = event.target.value.slice(0, position).replaceAll(",", "").length;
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
      onBlur={props.onBlur}
    />
    <input type="hidden" name={name} value={raw} disabled={props.disabled} />
  </>;
}
