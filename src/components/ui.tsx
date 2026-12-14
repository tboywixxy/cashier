import Link from "next/link";
import { useId } from "react";
export function Brand() {
  return (
    <div className="brand">
      <span className="brandmark">CR</span>
      <span>Cashier Records</span>
    </div>
  );
}
export function Notice({
  error,
  success,
}: {
  error?: string;
  success?: string;
}) {
  return error ? (
    <div role="alert" className="banner error">
      {error}
    </div>
  ) : success ? (
    <div role="status" className="banner success">
      {success}
    </div>
  ) : null;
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
      <input
        id={id}
        name={name}
        type={type}
        required={required}
        defaultValue={defaultValue}
        min={min}
        max={max}
        placeholder={placeholder}
      />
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
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={name}
        required={required}
        defaultValue={defaultValue ?? ""}
      >
        <option value="" disabled>
          Choose…
        </option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}
export function ExportLinks() {
  return (
    <div className="inline">
      {[
        "fundings",
        "receipts",
        "allocations",
        "acknowledgements",
        "daily_reports",
        "report_lines",
        "corrections",
      ].map((table) => (
        <Link
          className="btn secondary small"
          key={table}
          href={`/api/export?table=${table}`}
        >
          {table.replaceAll("_", " ")} CSV
        </Link>
      ))}
    </div>
  );
}
