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

/** Each category has its own accent so tools are recognisable at a glance. */
export const CATEGORY_ACCENTS: Record<ToolCategoryId, { tile: string; text: string; dot: string; soft: string }> = {
  organize: { tile: "bg-orange-100 text-orange-600", text: "text-orange-600", dot: "bg-orange-500", soft: "bg-orange-50" },
  optimize: { tile: "bg-emerald-100 text-emerald-600", text: "text-emerald-600", dot: "bg-emerald-500", soft: "bg-emerald-50" },
  "to-pdf": { tile: "bg-sky-100 text-sky-600", text: "text-sky-600", dot: "bg-sky-500", soft: "bg-sky-50" },
  "from-pdf": { tile: "bg-violet-100 text-violet-600", text: "text-violet-600", dot: "bg-violet-500", soft: "bg-violet-50" },
  edit: { tile: "bg-pink-100 text-pink-600", text: "text-pink-600", dot: "bg-pink-500", soft: "bg-pink-50" },
  security: { tile: "bg-teal-100 text-teal-700", text: "text-teal-700", dot: "bg-teal-500", soft: "bg-teal-50" },
};

const SIZES = {
  sm: { tile: "size-8 rounded-lg", icon: "size-4" },
  md: { tile: "size-11 rounded-xl", icon: "size-5.5" },
  lg: { tile: "size-14 rounded-2xl", icon: "size-7" },
};

export function ToolIcon({ icon, category, size = "md", className }: { icon: string; category: ToolCategoryId; size?: keyof typeof SIZES; className?: string }) {
  const Icon = ICONS[icon] ?? FileText;
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center", SIZES[size].tile, CATEGORY_ACCENTS[category].tile, className)} aria-hidden>
      <Icon className={SIZES[size].icon} strokeWidth={2} />
    </span>
  );
}
