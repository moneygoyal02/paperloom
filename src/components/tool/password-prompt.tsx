"use client";

import { LockKeyhole } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button, Modal } from "../ui";

/** Asks for the password of a protected PDF. The password stays in the browser until the task is started. */
export function PasswordPrompt({ fileName, incorrect, onSubmit, onCancel }: { fileName: string; incorrect: boolean; onSubmit: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password) {
      onSubmit(password);
    }
  };
  return (
    <Modal open onClose={onCancel} title="Password required">
      <form onSubmit={submit}>
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
            <LockKeyhole className="size-5" aria-hidden />
          </span>
          <p className="text-sm leading-6 text-slate-700">
            <span className="break-all font-semibold text-slate-900">{fileName}</span> is password protected. Enter its password to continue.
          </p>
        </div>
        <label className="mt-4 block text-sm font-medium text-slate-800" htmlFor="pdf-password">
          Password
        </label>
        <input id="pdf-password" type="password" autoFocus autoComplete="off" className="input mt-1.5" value={password} onChange={(event) => setPassword(event.target.value)} />
        {incorrect ? <p className="mt-2 text-sm font-medium text-red-600">That password is not correct. Please try again.</p> : null}
        <p className="mt-3 text-xs leading-5 text-slate-500">Passwords are used only for this task and are erased when it finishes. They are never guessed or recovered.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!password}>
            Unlock
          </Button>
        </div>
      </form>
    </Modal>
  );
}
