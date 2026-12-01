"use client";

import { useEffect, useState } from "react";

/**
 * The width a rendered page may take inside its scrollable frame, kept up to date
 * while the frame is resized (window size, phone rotation, side panel).
 *
 * Returns a ref callback for the frame, the width, and whether the frame has been
 * measured yet. A callback is used instead of a ref object because the frame is
 * usually rendered later than the component (a spinner is shown until the document
 * has loaded): an effect that reads a ref once on mount would find nothing and never
 * measure. Callers wait for `measured` before drawing, so that a page is not first
 * drawn at the initial width and then again, visibly, at the real one.
 */
export function useFitWidth(limits: { minimum: number; maximum: number; initial: number; padding?: number }): [(element: HTMLDivElement | null) => void, number, boolean] {
  const { minimum, maximum, initial, padding = 24 } = limits;
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(initial);
  const [measured, setMeasured] = useState(false);

  useEffect(() => {
    if (!frame) {
      return;
    }
    const measure = () => {
      setWidth(Math.max(minimum, Math.min(maximum, frame.clientWidth - padding)));
      setMeasured(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, minimum, maximum, padding]);

  return [setFrame, width, measured];
}
