/** Small formatting helpers shared by the browser and the server. */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "-";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

export function plural(count: number, noun: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? noun : (pluralForm ?? `${noun}s`)}`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${Math.max(1, Math.round(seconds))} s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds % 60)} s`;
}

export function formatDateTime(timestamp: number): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function fileStem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

/** Turn a selection such as [1, 2, 3, 7] into "1-3, 7". */
export function compactPageList(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = 0;
  while (start < sorted.length) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) {
      end += 1;
    }
    parts.push(end > start ? `${sorted[start]}-${sorted[end]}` : `${sorted[start]}`);
    start = end + 1;
  }
  return parts.join(", ");
}

/** Parse "1-3, 7, 10-" into page numbers (1-based). Returns null when the text is not valid. */
export function parsePageList(text: string, pageCount: number): number[] | null {
  const pages: number[] = [];
  const tokens = text
    .split(/[,;\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  for (const token of tokens) {
    const range = /^(\d*)-(\d*)$/.exec(token);
    if (range) {
      const first = range[1] ? Number(range[1]) : 1;
      const last = range[2] ? Number(range[2]) : pageCount;
      if (first < 1 || last < 1 || first > pageCount || last > pageCount) {
        return null;
      }
      const step = last >= first ? 1 : -1;
      for (let page = first; page !== last + step; page += step) {
        pages.push(page);
      }
    } else if (/^\d+$/.test(token)) {
      const page = Number(token);
      if (page < 1 || page > pageCount) {
        return null;
      }
      pages.push(page);
    } else {
      return null;
    }
  }
  return pages;
}

/**
 * A moment as a PDF writes it, in the time of the place it is given for: `D:20261203142500+01'00'`.
 * `minutesAhead` is how far that place is ahead of Greenwich; a browser knows it for its own
 * place (`-date.getTimezoneOffset()`), which is what a remark on a page should carry.
 */
export function pdfDate(moment: Date, minutesAhead = -moment.getTimezoneOffset()): string {
  const two = (value: number): string => String(Math.trunc(Math.abs(value))).padStart(2, "0");
  // The clock of that place, read off a moment that Greenwich shows it as.
  const shown = new Date(moment.getTime() + minutesAhead * 60_000);
  const zone = minutesAhead === 0 ? "Z" : `${minutesAhead > 0 ? "+" : "-"}${two(minutesAhead / 60)}'${two(minutesAhead % 60)}'`;
  const year = String(shown.getUTCFullYear()).padStart(4, "0");
  return `D:${year}${two(shown.getUTCMonth() + 1)}${two(shown.getUTCDate())}${two(shown.getUTCHours())}${two(shown.getUTCMinutes())}${two(shown.getUTCSeconds())}${zone}`;
}

/** "2 hours", "45 minutes", "3 days": how long files are kept. */
export function formatRetention(minutes: number): string {
  if (minutes % 1440 === 0) {
    return plural(minutes / 1440, "day");
  }
  if (minutes % 60 === 0) {
    return plural(minutes / 60, "hour");
  }
  return plural(minutes, "minute");
}
