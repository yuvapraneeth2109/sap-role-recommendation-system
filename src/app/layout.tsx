import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SAP Role Recommendation",
  description: "Retrieval-grounded, advisory-only SAP role design workbench for Security Administrators",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
