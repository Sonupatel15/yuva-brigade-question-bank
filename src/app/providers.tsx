"use client";

import type { ReactNode } from "react";
import { UiProvider } from "../web/components/ui";
import { AuthProvider } from "../web/lib/auth";
import { RouterProvider } from "../web/lib/router";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <RouterProvider>
      <UiProvider>
        <AuthProvider>{children}</AuthProvider>
      </UiProvider>
    </RouterProvider>
  );
}
