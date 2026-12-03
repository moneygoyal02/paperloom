"use client";

/** Renders a tool's options from its declarative field list. */
import clsx from "clsx";
import { Check, Eye, EyeOff, Paperclip, X } from "lucide-react";
import { useId, useRef, useState } from "react";

import { acceptAttribute } from "@/lib/file-kinds";
import { formatBytes } from "@/lib/format";
import type { FieldCondition, OptionField, PasswordField, PositionField, ToolDefinition } from "@/lib/tools/types";

import { ProgressBar } from "../ui";
import type { UploadItem } from "./use-uploads";

export type FieldValues = Record<string, string | number | boolean>;
export type AssetItems = Record<string, UploadItem | undefined>;

const CONFIRM_SUFFIX = "__confirm";

export function defaultValues(tool: ToolDefinition): FieldValues {
  const values: FieldValues = {};
  for (const field of tool.fields) {
    if (field.type === "password") {
      values[field.key] = "";
      values[field.key + CONFIRM_SUFFIX] = "";
    } else if (field.type !== "asset") {
      values[field.key] = field.default;
    }
  }
  return values;
}

export function fieldVisible(condition: FieldCondition | undefined, values: FieldValues, assets: AssetItems): boolean {
  if (!condition) {
    return true;
  }
  if (condition.filled !== undefined) {
    const value = values[condition.field];
    const filled = (typeof value === "string" && value.length > 0) || Boolean(assets[condition.field]);
    return filled === condition.filled;
  }
  const expected = Array.isArray(condition.is) ? condition.is : [condition.is];
  return expected.some((candidate) => String(candidate) === String(values[condition.field]));
}

/** The first problem that stops the form from being submitted, or null. */
export function formProblem(tool: ToolDefinition, values: FieldValues, assets: AssetItems): string | null {
  for (const field of tool.fields) {
    if (!fieldVisible(field.showWhen, values, assets)) {
      continue;
    }
    if (field.type === "password") {
      const value = String(values[field.key] ?? "");
      if (field.required && !value) {
        return `Enter the ${field.label.toLowerCase()}.`;
      }
      if (field.create && value && value !== String(values[field.key + CONFIRM_SUFFIX] ?? "")) {
        return `The two entries for “${field.label}” do not match.`;
      }
    } else if (field.type === "asset") {
      const asset = assets[field.key];
      if (field.required && !asset) {
        return `Choose a file for “${field.label}”.`;
      }
      if (asset && asset.status === "uploading") {
        return `“${asset.name}” is still uploading.`;
      }
      if (asset && asset.status === "error") {
        return asset.error ?? `“${asset.name}” could not be uploaded.`;
      }
    } else if ((field.type === "text" || field.type === "textarea" || field.type === "pages") && field.required && !String(values[field.key] ?? "").trim()) {
      return `Fill in “${field.label}”.`;
    }
  }
  return null;
}

/** Values to send to the server: visible fields only, without the confirmation copies. */
export function submittedValues(tool: ToolDefinition, values: FieldValues, assets: AssetItems): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of tool.fields) {
    if (field.type === "asset" || !fieldVisible(field.showWhen, values, assets)) {
      continue;
    }
    result[field.key] = values[field.key];
  }
  return result;
}

function Label({ field, htmlFor }: { field: OptionField; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-slate-800">
      {field.label}
    </label>
  );
}

function Help({ children }: { children?: string }) {
  return children ? <p className="mt-1.5 text-xs leading-5 text-slate-500">{children}</p> : null;
}

function PositionGrid({ field, value, onChange, disabled }: { field: PositionField; value: string; onChange: (value: string) => void; disabled: boolean }) {
  const names: Record<string, string> = { top: "Top", middle: "Middle", bottom: "Bottom", left: "left", center: "centre", right: "right" };
  return (
    <div className="flex items-start gap-4">
      <div className="grid w-28 grid-cols-3 gap-1.5 rounded-xl border border-slate-300 bg-white p-2" role="radiogroup" aria-label={field.label}>
        {field.rows.flatMap((row) =>
          ["left", "center", "right"].map((column) => {
            const key = `${row}-${column}`;
            const active = value === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`${names[row]} ${names[column]}`}
                title={`${names[row]} ${names[column]}`}
                disabled={disabled}
                onClick={() => onChange(key)}
                className={clsx("flex aspect-square items-center justify-center rounded-md border transition", active ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-slate-50 hover:border-brand-400 hover:bg-brand-50")}
              >
                {active ? <Check className="size-3.5" /> : null}
              </button>
            );
          }),
        )}
      </div>
      {field.mosaic ? (
        <label className="mt-1 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="size-4 accent-brand-600" checked={value === "mosaic"} disabled={disabled} onChange={(event) => onChange(event.target.checked ? "mosaic" : field.default)} />
          Mosaic (repeat across the page)
        </label>
      ) : null}
    </div>
  );
}

function PasswordInput({ field, values, onChange, disabled }: { field: PasswordField; values: FieldValues; onChange: (key: string, value: string) => void; disabled: boolean }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const value = String(values[field.key] ?? "");
  const confirmation = String(values[field.key + CONFIRM_SUFFIX] ?? "");
  const checks = [
    { ok: value.length >= 8, label: "At least 8 characters" },
    { ok: /[a-z]/.test(value) && /[A-Z]/.test(value), label: "Lower and upper case" },
    { ok: /\d/.test(value), label: "A number" },
    { ok: /[^A-Za-z0-9]/.test(value), label: "A special character" },
  ];
  return (
    <div>
      <Label field={field} htmlFor={id} />
      <div className="relative">
        <input id={id} type={shown ? "text" : "password"} autoComplete={field.create ? "new-password" : "off"} className="input pr-10" value={value} disabled={disabled} maxLength={127} onChange={(event) => onChange(field.key, event.target.value)} />
        <button type="button" className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100" aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {field.create ? (
        <>
          <input
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            aria-label={`Repeat ${field.label.toLowerCase()}`}
            placeholder="Repeat to confirm"
            className={clsx("input mt-2", confirmation && confirmation !== value && "border-red-400")}
            value={confirmation}
            disabled={disabled}
            maxLength={127}
            onChange={(event) => onChange(field.key + CONFIRM_SUFFIX, event.target.value)}
          />
          {confirmation && confirmation !== value ? <p className="mt-1 text-xs font-medium text-red-600">The passwords do not match.</p> : null}
          {value ? (
            <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
              {checks.map((check) => (
                <li key={check.label} className={clsx("flex items-center gap-1.5 text-xs", check.ok ? "text-emerald-700" : "text-slate-500")}>
                  <span className={clsx("flex size-3.5 items-center justify-center rounded-full", check.ok ? "bg-emerald-100" : "bg-slate-200")}>{check.ok ? <Check className="size-2.5" /> : null}</span>
                  {check.label}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      <Help>{field.help}</Help>
    </div>
  );
}

interface OptionsFormProps {
  tool: ToolDefinition;
  values: FieldValues;
  assets: AssetItems;
  capabilities: { ocr: boolean };
  disabled?: boolean;
  onChange: (key: string, value: string | number | boolean) => void;
  onAssetChange: (fieldKey: string, file: File | null) => void;
}

export function OptionsForm({ tool, values, assets, capabilities, disabled = false, onChange, onAssetChange }: OptionsFormProps) {
  const formId = useId();
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const visible = tool.fields.filter((field) => fieldVisible(field.showWhen, values, assets));
  if (visible.length === 0) {
    return null;
  }

  // Keep fields in order while starting a new titled section whenever the group changes.
  const sections: Array<{ title: string | null; fields: OptionField[] }> = [];
  for (const field of visible) {
    const title = field.group ?? null;
    const last = sections[sections.length - 1];
    if (last && last.title === title) {
      last.fields.push(field);
    } else {
      sections.push({ title, fields: [field] });
    }
  }

  const renderField = (field: OptionField) => {
    const id = `${formId}-${field.key}`;
    // A tool that works on this device recognises text with its own helper; only a tool of the server depends on what the server has.
    const unavailable = field.requires === "ocr" && !capabilities.ocr && tool.execution !== "local";
    const isDisabled = disabled || unavailable;
    const value = values[field.key];
    switch (field.type) {
      case "segmented":
        return (
          <fieldset key={field.key} disabled={isDisabled}>
            <legend className="mb-1.5 text-sm font-medium text-slate-800">{field.label}</legend>
            <div className={clsx("grid gap-2", field.choices.some((choice) => choice.hint) ? "grid-cols-1" : field.choices.length > 3 ? "grid-cols-2" : "grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))]")}>
              {field.choices.map((choice) => {
                const active = String(value) === choice.value;
                return (
                  <label key={choice.value} className={clsx("flex cursor-pointer rounded-xl border px-3 py-2.5 text-sm transition", active ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600" : "border-slate-300 bg-white hover:border-slate-400", choice.hint ? "items-start gap-3" : "items-center justify-center text-center")}>
                    <input type="radio" name={id} className={clsx(choice.hint ? "mt-1 size-4 accent-brand-600" : "sr-only")} checked={active} onChange={() => onChange(field.key, choice.value)} />
                    <span>
                      <span className={clsx("block font-semibold", active ? "text-brand-800" : "text-slate-800")}>{choice.label}</span>
                      {choice.hint ? <span className="mt-0.5 block text-xs leading-5 text-slate-600">{choice.hint}</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>
            <Help>{field.help}</Help>
          </fieldset>
        );
      case "select":
        return (
          <div key={field.key}>
            <Label field={field} htmlFor={id} />
            <select id={id} className="input" value={String(value)} disabled={isDisabled} onChange={(event) => onChange(field.key, event.target.value)}>
              {field.choices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
            <Help>{field.help}</Help>
          </div>
        );
      case "toggle":
        return (
          <div key={field.key}>
            <label className={clsx("flex items-start gap-3", isDisabled && "opacity-60")}>
              <span className="relative mt-0.5 inline-flex shrink-0">
                <input type="checkbox" role="switch" className="peer sr-only" checked={Boolean(value) && !unavailable} disabled={isDisabled} onChange={(event) => onChange(field.key, event.target.checked)} />
                <span className="h-5.5 w-10 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2" />
                <span className="absolute left-0.5 top-0.5 size-4.5 rounded-full bg-white shadow transition peer-checked:translate-x-4.5" />
              </span>
              <span className="text-sm font-medium text-slate-800">{field.label}</span>
            </label>
            <Help>{unavailable ? "Not available: OCR language data is not installed on this server." : field.help}</Help>
          </div>
        );
      case "number":
        return (
          <div key={field.key}>
            <Label field={field} htmlFor={id} />
            <div className="relative">
              <input
                id={id}
                type="number"
                inputMode="decimal"
                className={clsx("input", field.unit && "pr-12")}
                value={String(value)}
                min={field.min}
                max={field.max}
                step={field.step ?? 1}
                disabled={isDisabled}
                onChange={(event) => onChange(field.key, event.target.value === "" ? "" : Number(event.target.value))}
                onBlur={(event) => {
                  const number = Number(event.target.value);
                  onChange(field.key, Number.isFinite(number) && event.target.value !== "" ? Math.min(field.max, Math.max(field.min, number)) : field.default);
                }}
              />
              {field.unit ? <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500">{field.unit}</span> : null}
            </div>
            <Help>{field.help}</Help>
          </div>
        );
      case "slider": {
        const number = Number(value);
        return (
          <div key={field.key}>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor={id} className="text-sm font-medium text-slate-800">
                {field.label}
              </label>
              <span className="text-sm tabular-nums text-slate-600">{field.percent ? `${Math.round(number * 100)}%` : number}</span>
            </div>
            <input id={id} type="range" className="w-full accent-brand-600" value={number} min={field.min} max={field.max} step={field.step ?? 1} disabled={isDisabled} onChange={(event) => onChange(field.key, Number(event.target.value))} />
            <Help>{field.help}</Help>
          </div>
        );
      }
      case "text":
      case "pages":
        return (
          <div key={field.key}>
            <Label field={field} htmlFor={id} />
            <input id={id} type="text" className="input" value={String(value ?? "")} placeholder={field.placeholder} maxLength={field.type === "text" ? field.maxLength : 5000} disabled={isDisabled} onChange={(event) => onChange(field.key, event.target.value)} />
            {field.type === "text" && field.suggestions ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {field.suggestions.map((suggestion) => (
                  <button key={suggestion} type="button" disabled={isDisabled} onClick={() => onChange(field.key, suggestion)} className={clsx("rounded-full border px-2.5 py-1 text-xs font-medium transition", value === suggestion ? "border-brand-600 bg-brand-50 text-brand-800" : "border-slate-300 bg-white text-slate-700 hover:border-slate-400")}>
                    {suggestion}
                  </button>
                ))}
              </div>
            ) : null}
            <Help>{field.help}</Help>
          </div>
        );
      case "textarea":
        return (
          <div key={field.key}>
            <Label field={field} htmlFor={id} />
            <textarea id={id} className="input min-h-24" value={String(value ?? "")} placeholder={field.placeholder} maxLength={field.maxLength} disabled={isDisabled} onChange={(event) => onChange(field.key, event.target.value)} />
            <Help>{field.help}</Help>
          </div>
        );
      case "color":
        return (
          <div key={field.key} className="flex items-center justify-between gap-3">
            <label htmlFor={id} className="text-sm font-medium text-slate-800">
              {field.label}
            </label>
            <span className="flex items-center gap-2">
              <span className="text-xs uppercase tabular-nums text-slate-500">{String(value)}</span>
              <input id={id} type="color" className="h-9 w-12 cursor-pointer rounded-lg border border-slate-300 bg-white p-0.5" value={String(value)} disabled={isDisabled} onChange={(event) => onChange(field.key, event.target.value)} />
            </span>
          </div>
        );
      case "position":
        return (
          <div key={field.key}>
            <p className="mb-1.5 text-sm font-medium text-slate-800">{field.label}</p>
            <PositionGrid field={field} value={String(value)} disabled={isDisabled} onChange={(next) => onChange(field.key, next)} />
            <Help>{field.help}</Help>
          </div>
        );
      case "password":
        return <PasswordInput key={field.key} field={field} values={values} disabled={isDisabled} onChange={onChange} />;
      case "asset": {
        const asset = assets[field.key];
        return (
          <div key={field.key}>
            <p className="mb-1.5 text-sm font-medium text-slate-800">{field.label}</p>
            <input
              ref={(element) => {
                fileInputs.current[field.key] = element;
              }}
              type="file"
              className="hidden"
              accept={acceptAttribute(field.kinds)}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  onAssetChange(field.key, file);
                }
                event.target.value = "";
              }}
            />
            {asset ? (
              <div className="rounded-xl border border-slate-300 bg-white p-3">
                <div className="flex items-center gap-2">
                  <Paperclip className="size-4 shrink-0 text-slate-500" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{asset.name}</span>
                  <span className="shrink-0 text-xs text-slate-500">{formatBytes(asset.size)}</span>
                  <button type="button" aria-label={`Remove ${asset.name}`} disabled={isDisabled} className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-red-600" onClick={() => onAssetChange(field.key, null)}>
                    <X className="size-4" />
                  </button>
                </div>
                {asset.status === "uploading" ? (
                  <div className="mt-2">
                    <ProgressBar value={asset.progress} />
                  </div>
                ) : null}
                {asset.status === "error" ? <p className="mt-2 text-xs font-medium text-red-600">{asset.error}</p> : null}
              </div>
            ) : (
              <button type="button" disabled={isDisabled} onClick={() => fileInputs.current[field.key]?.click()} className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-400 bg-white px-3 py-3 text-sm font-semibold text-slate-700 transition hover:border-brand-500 hover:bg-brand-50 hover:text-brand-800">
                <Paperclip className="size-4" /> {field.buttonLabel}
              </button>
            )}
            <Help>{field.help}</Help>
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      {sections.map((section, index) => (
        <div key={`${section.title ?? "main"}-${index}`} className="space-y-4">
          {section.title ? <h3 className="border-t border-slate-200 pt-4 text-xs font-bold uppercase tracking-wider text-slate-500">{section.title}</h3> : null}
          {section.fields.map(renderField)}
        </div>
      ))}
    </div>
  );
}
