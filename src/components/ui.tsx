import { useId } from "react";
import Image from "next/image";
import { CustomSelect } from "@/components/custom-select";
import { Toast } from "@/components/toast";
import { AmountInput } from "@/components/amount-input";
import { ExportLinks as ExportLinksClient } from "@/components/export-links";
export function Brand() {
  return (
    <div className="brand brand-graphic">
      <Image src="/brand/e-dollar-full.png" alt="E-Dollar Group" width={360} height={120} priority />
    </div>
  );
}
export function Notice({
  error,
  success,
  noticeId,
}: {
  error?: string;
  success?: string;
  noticeId?: string;
}) {
  return <Toast key={noticeId ?? `${error ?? ""}:${success ?? ""}`} error={error} success={success} />;
}
export function Badge({
  children,
  tone = "good",
}: {
  children: React.ReactNode;
  tone?: "good" | "warn" | "bad" | "neutral";
}) {
  return (
    <span className={`badge ${tone === "good" ? "" : tone}`}>{children}</span>
  );
}
export function Card({
  title,
  description,
  children,
  className = "span12",
  action,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  return (
    <section className={`card ${className}`}>
      <div className="cardhead">
        <div>
          <h2>{title}</h2>
          {description && <p className="tiny">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Field({
  label,
  name,
  type = "text",
  required = false,
  defaultValue,
  min,
  max,
  placeholder,
}: {
  label: string;
  name: string;
  type?: string;
  required?: boolean;
  defaultValue?: string;
  min?: string;
  max?: string;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {["amount", "line_amount", "corrected_amount"].includes(name) ? <AmountInput
        id={id}
        name={name}
        required={required}
        defaultValue={defaultValue}
        min={min ?? "0"}
        max={max}
        placeholder={placeholder ?? "0.00"}
      /> : <input
        id={id}
        name={name}
        type={type}
        required={required}
        defaultValue={defaultValue}
        min={min}
        max={max}
        placeholder={placeholder}
      />}
    </div>
  );
}
export function Select({
  label,
  name,
  options,
  required = true,
  defaultValue,
}: {
  label: string;
  name: string;
  options: { value: string; label: string }[];
  required?: boolean;
  defaultValue?: string;
}) {
  return (
    <CustomSelect
      key={`${name}:${defaultValue ?? ""}`}
      label={label}
      name={name}
      options={options}
      defaultValue={defaultValue}
      required={required}
    />
  );
}
export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}
export function ExportLinks() {
  return <ExportLinksClient />;
}
