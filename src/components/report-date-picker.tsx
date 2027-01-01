import styles from "@/app/cashier/cashier.module.css";

export function ReportDatePicker({ date, today, action, tab, fixed = false }: {
  date: string;
  today: string;
  action: string;
  tab?: string;
  fixed?: boolean;
}) {
  return (
    <form action={action} method="get" className={styles.datePicker}>
      {tab && <input type="hidden" name="tab" value={tab} />}
      <label htmlFor="report-date">Report date</label>
      <div className={styles.datePickerControls}>
        <input id="report-date" type="date" name="date" defaultValue={date} key={date} max={today} min="0001-01-01" required disabled={fixed} />
        {!fixed && <button className="btn" type="submit">View date</button>}
      </div>
      <p className="muted">{fixed ? "This resubmission link is fixed to the cleared date." : "Choose today or an earlier day to fill a missed report. Use today's passcode."}</p>
    </form>
  );
}
