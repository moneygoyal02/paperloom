import {
  Archive,
  BookOpen,
  ClipboardList,
  Code,
  Combine,
  Crop,
  Eraser,
  EyeOff,
  FileImage,
  FileMinus,
  FileOutput,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  FileType,
  Gauge,
  GitCompare,
  Globe,
  Hash,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  LayoutGrid,
  Lock,
  LockOpen,
  MessageSquare,
  Minimize2,
  PenLine,
  Pencil,
  Presentation,
  RotateCw,
  Scissors,
  Shapes,
  ShieldCheck,
  Signature,
  Stamp,
  Type,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/cn";
import type { ToolCategoryId } from "@/lib/tools/types";

const ICONS: Record<string, LucideIcon> = {
  Archive,
  BookOpen,
  ClipboardList,
  Code,
  Combine,
  Crop,
  Eraser,
  EyeOff,
  FileImage,
  FileMinus,
  FileOutput,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  FileType,
  Gauge,
  GitCompare,
  Globe,
  Hash,
  Highlighter,
  Image: ImageIcon,
  ImagePlus,
  Layers,
  LayoutGrid,
  Lock,
  LockOpen,
  MessageSquare,
  Minimize2,
  PenLine,
  Pencil,
  Presentation,
  RotateCw,
  Scissors,
  Shapes,
  ShieldCheck,
  Signature,
  Stamp,
  Type,
  Wrench,
  Zap,
};

/**
 * Each category has a colour, shown as a small dot next to its name - in the menus, the chips
 * and the headings. The tiles of the tools are one neutral style whatever the category
 * (docs/22-redesign-plan.md, section 2).
 */
export const CATEGORY_ACCENTS: Record<ToolCategoryId, { text: string; dot: string }> = {
  organize: { text: "text-orange-700", dot: "bg-orange-500" },
  optimize: { text: "text-emerald-700", dot: "bg-emerald-500" },
  "to-pdf": { text: "text-sky-700", dot: "bg-sky-500" },
  "from-pdf": { text: "text-violet-700", dot: "bg-violet-500" },
  edit: { text: "text-pink-700", dot: "bg-pink-500" },
  security: { text: "text-teal-700", dot: "bg-teal-500" },
};

const SIZES = {
  sm: { tile: "size-8 rounded-md", icon: "size-4" },
  md: { tile: "size-10 rounded-lg", icon: "size-5" },
  lg: { tile: "size-12 rounded-xl", icon: "size-6" },
};

export function ToolIcon({ icon, size = "md", className }: { icon: string; category?: ToolCategoryId; size?: keyof typeof SIZES; className?: string }) {
  const Icon = ICONS[icon] ?? FileText;
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center bg-slate-100 text-slate-700", SIZES[size].tile, className)} aria-hidden>
      <Icon className={SIZES[size].icon} strokeWidth={1.75} />
    </span>
  );
}
