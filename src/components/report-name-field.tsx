"use client";

import { useId, useState } from "react";
import { CustomSelect } from "@/components/custom-select";
import styles from "./report-name-field.module.css";

export function ReportNameField({
  name,
  names,
  value,
  onValueChange,
}: {
  name: string;
  names: string[];
  value: string;
  onValueChange: (value: string) => void;
}) {
  const id = useId();
  const [addingName, setAddingName] = useState(false);
  const savedName = names.some((item) => item === value);
  const showInput = names.length === 0 || addingName || (!!value && !savedName);

  return (
    <div className={styles.field}>
      {showInput ? (
        <>
          <label htmlFor={id}>Your name</label>
          <input
            id={id}
            name={name}
            type="text"
            required
            maxLength={120}
            autoComplete="name"
            placeholder="Enter your full name"
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
          />
        </>
      ) : (
        <CustomSelect
          key={value}
          label="Your name"
          name={name}
          defaultValue={value}
          options={names.map((item) => ({ value: item, label: item }))}
          onValueChange={onValueChange}
        />
      )}
      {names.length > 0 && (
        <button
          type="button"
          className={styles.switch}
          onClick={() => {
            onValueChange("");
            setAddingName(!showInput);
          }}
        >
          {showInput ? "Choose saved name" : "New name"}
        </button>
      )}
    </div>
  );
}
