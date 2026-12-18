/**
 * What the pages show of a tool without needing the whole registry: its name, its line, its
 * icon, its category, and what it takes. The header, the footer, the homepage and the result
 * screen are drawn from these summaries, which the server components that render them hand
 * over as a property - a few kilobytes written into the page. The registry itself, with the
 * texts and the options of all 43 tools, is read only when the pages are built; a visitor's
 * browser never fetches it (docs/22-redesign-plan.md, section 4).
 *
 * This module imports types only, so that a client component can import it without carrying
 * the registry along.
 */
import type { FileKind } from "@/lib/file-kinds";

import type { ToolCategoryId, ToolDefinition, WorkspaceConfig } from "./types";

export interface ToolSummary {
  slug: string;
  title: string;
  tagline: string;
  category: ToolCategoryId;
  icon: string;
  accepts: FileKind[];
  minFiles: number;
  maxFiles: number;
  popular: boolean;
  workspace: WorkspaceConfig["type"];
}

export function summarize(tool: ToolDefinition): ToolSummary {
  return {
    slug: tool.slug,
    title: tool.title,
    tagline: tool.tagline,
    category: tool.category,
    icon: tool.icon,
    accepts: [...tool.accepts],
    minFiles: tool.minFiles,
    maxFiles: tool.maxFiles,
    popular: tool.popular === true,
    workspace: tool.workspace.type,
  };
}

/** The summaries of one category, in the order of the catalog. */
export function summariesInCategory(catalog: readonly ToolSummary[], category: ToolCategoryId): ToolSummary[] {
  return catalog.filter((tool) => tool.category === category);
}

/** The tools whose name, line or address contains the words typed, in the order of the catalog. */
export function searchCatalog(catalog: readonly ToolSummary[], query: string): ToolSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...catalog];
  }
  const words = needle.split(/\s+/);
  return catalog.filter((tool) => {
    const haystack = `${tool.title} ${tool.tagline} ${tool.slug.replaceAll("-", " ")}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
