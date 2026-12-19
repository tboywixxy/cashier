import type { Metadata } from "next";
import { Suspense } from "react";
import { NavigationProgress } from "@/components/navigation-progress";
import { FormSubmissionFeedback } from "@/components/form-submission-feedback";
import "@fontsource-variable/inter";
import "./globals.css";

export const metadata: Metadata = {
  title: "E-Dollar Group | Cashier Records",
  description: "Daily cashier records for teams",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <Suspense fallback={null}><NavigationProgress /></Suspense>
        <Suspense fallback={null}><FormSubmissionFeedback /></Suspense>
        {children}
      </body>
    </html>
  );
}
