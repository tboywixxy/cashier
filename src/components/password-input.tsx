"use client";

import { useState } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";

export function PasswordInput({
  id,
  name,
  label,
  autoComplete,
  inputMode,
  minLength,
  maxLength,
  required = true,
  placeholder,
  recoveryLink,
}: {
  id: string;
  name: string;
  label: string;
  autoComplete: "current-password" | "new-password" | "off";
  inputMode?: "numeric" | "text";
  minLength?: number;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
  recoveryLink?: React.ReactNode;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      {recoveryLink ? (
        <div className="password-label-row">
          <label htmlFor={id}>{label}</label>
          {recoveryLink}
        </div>
      ) : (
        <label htmlFor={id}>{label}</label>
      )}
      <div className="password-field">
        {recoveryLink && <LockKeyhole size={19} aria-hidden="true" />}
        <input
          placeholder={placeholder}
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          inputMode={inputMode}
          minLength={minLength}
          maxLength={maxLength}
          required={required}
        />
        <button
          type="button"
          className="password-toggle"
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={19} /> : <Eye size={19} />}
        </button>
      </div>
    </div>
  );
}
