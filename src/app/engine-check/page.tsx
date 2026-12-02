import type { Metadata } from "next";

import { EngineCheck } from "@/components/engine-check/engine-check";

export const metadata: Metadata = {
  title: "Engine check",
  description: "Tests the engine that processes files on your own device, in this browser.",
  robots: { index: false, follow: false },
};

/**
 * The verification page of the local engine (docs/09-phase-2-plan.md, section 9). It is linked
 * from nowhere in a build with tools; it exists so that the foundation can be checked on any
 * browser, phone or host by opening one address.
 */
export default function EngineCheckPage() {
  return <EngineCheck />;
}
