export type ReportClearStage = "cashier" | "confirmer" | "telecel" | "customer-care";

export type ReportClearTarget = {
  stage: ReportClearStage;
  day: string;
  period: "morning" | "night";
  personId: string | null;
  shiftId?: string;
  seat?: 1 | 2;
  label: string;
};

export type ReportClearPreview = {
  version: string;
  counts: Record<string, number>;
};

export type ReportResetContext = {
  id: string;
  companyId: string;
  day: string;
  period: "morning" | "night";
  deviceId?: string;
  slots: string[];
};
