"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { startTracking, trackView } from "@/lib/analytics";

// Mounted once in the root layout. Starts click/visit tracking and records a
// view per route. The home route ("/") is a single-page app whose screens are
// tabs, so NuanyuApp records those views itself as "/#<tab>".
export default function Analytics() {
  const pathname = usePathname();

  useEffect(() => {
    startTracking();
  }, []);

  useEffect(() => {
    if (pathname && pathname !== "/") trackView(pathname);
  }, [pathname]);

  return null;
}
