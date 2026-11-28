import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { Providers } from "./providers";
import "@fontsource/noto-sans-kannada/kannada-400.css";
import "@fontsource/noto-sans-kannada/kannada-700.css";
import "../web/styles.css";

export const metadata: Metadata = {
  title: "Vande Mataram Rathayatra | Question Paper Platform",
  description: "Yuva Brigade's Vande Mataram Rathayatra online test portal. Sign in or join with a session code.",
  icons: { icon: { url: "/favicon.svg", type: "image/svg+xml" } },
};

export const viewport: Viewport = { viewportFit: "cover", themeColor: "#0F4C5C" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
