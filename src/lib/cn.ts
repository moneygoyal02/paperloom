import clsx, { type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The design system's own shadow sizes (see globals.css), so that they replace and are replaced
// by other shadow utilities the way the built-in sizes are.
const merge = extendTailwindMerge({ extend: { theme: { shadow: ["card", "lift"] } } });

/**
 * Join class names and let later ones win over earlier ones that set the same
 * property ("inline-flex" then "hidden" gives "hidden"). Plain concatenation is
 * not enough: in the generated stylesheet the order of two conflicting utilities
 * does not follow the order in the class attribute.
 */
export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
