"use client";

/** Account settings panels: profile, password and sessions, API keys, team. Each talks to /api/account/*. */
import { Check, Copy, KeyRound, Monitor, Trash2, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { formatDateTime, plural } from "@/lib/format";

import { PasswordInput, PasswordStrength } from "../auth/auth-forms";
import { buttonClass } from "../button-class";
import { api, useSession, type SessionUser } from "../providers";
import { Alert, Badge, Button, IconButton, Modal, Spinner } from "../ui";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export function Panel({ title, description, children, actions }: { title: string; description?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold tracking-tight text-slate-950">{title}</h2>
          {description ? <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p> : null}
        </div>
        {actions}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function Labelled({ label, htmlFor, children, hint }: { label: string; htmlFor: string; children: ReactNode; hint?: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-semibold text-slate-800">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

function Upsell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-brand-300 bg-brand-50/60 p-5">
      <p className="font-semibold text-slate-900">{title}</p>
      <p className="mt-1 text-sm leading-6 text-slate-600">{children}</p>
      <Link href="/pricing" className={buttonClass("primary", "md", "mt-4")}>
        See plans
      </Link>
    </div>
  );
}

// --------------------------------------------------------------------------- profile

export function ProfilePanel({ user }: { user: SessionUser }) {
  const { refresh } = useSession();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const emailChanged = email.trim().toLowerCase() !== user.email;
  const dirty = emailChanged || name.trim() !== user.name;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      await api("/api/account", { method: "PATCH", body: { name, email, ...(emailChanged ? { currentPassword } : {}) } });
      await refresh();
      setCurrentPassword("");
      setNotice({ tone: "success", text: "Your profile was saved." });
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Profile" description={`Member since ${formatDateTime(user.createdAt)}.`}>
      <form onSubmit={submit} className="grid max-w-xl gap-4">
        {notice ? (
          <Alert tone={notice.tone} onClose={() => setNotice(null)}>
            {notice.text}
          </Alert>
        ) : null}
        <Labelled label="Name" htmlFor={nameId}>
          <input id={nameId} className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoComplete="name" />
        </Labelled>
        <Labelled label="E-mail address" htmlFor={emailId} hint="Used to log in and to recover your password.">
          <input id={emailId} type="email" className="input" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} autoComplete="email" required />
        </Labelled>
        {emailChanged ? (
          <Labelled label="Current password" htmlFor={passwordId} hint="Needed to change the e-mail address.">
            <PasswordInput id={passwordId} value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" />
          </Labelled>
        ) : null}
        <div>
          <Button type="submit" loading={busy} disabled={!dirty}>
            Save changes
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function DeleteAccountPanel({ user }: { user: SessionUser }) {
  const { refresh } = useSession();
  const router = useRouter();
  const passwordId = useId();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPassword("");
    setProblem(null);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/account", { method: "DELETE", body: { password } });
      await refresh();
      router.replace("/");
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };

  return (
    <Panel title="Delete account" description="Deletes your account, your processing history and every file that is still stored. This cannot be undone.">
      <Button variant="danger" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" aria-hidden /> Delete my account
      </Button>
      <Modal open={open} onClose={close} title="Delete your account?">
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm leading-6 text-slate-600">
            The account <strong className="break-all text-slate-900">{user.email}</strong> will be removed together with its history and stored files. Enter your password to confirm.
          </p>
          {problem ? <Alert tone="error">{problem}</Alert> : null}
          <Labelled label="Password" htmlFor={passwordId}>
            <PasswordInput id={passwordId} value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
          </Labelled>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Keep my account
            </Button>
            <Button type="submit" variant="danger" loading={busy} disabled={!password}>
              Delete permanently
            </Button>
          </div>
        </form>
      </Modal>
    </Panel>
  );
}

// --------------------------------------------------------------------------- security

interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: number;
  lastSeenAt: number;
  userAgent: string | null;
}

/** "Chrome on Windows" from a user-agent string; good enough to recognise your own devices. */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) {
    return "Unknown device";
  }
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Chrome\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : /curl|node|python|undici/i.test(userAgent)
              ? "Script or API client"
              : "Browser";
  const system = /Windows/.test(userAgent) ? "Windows" : /Android/.test(userAgent) ? "Android" : /iPhone|iPad/.test(userAgent) ? "iOS" : /Mac OS X/.test(userAgent) ? "macOS" : /Linux/.test(userAgent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

export function SecurityPanel() {
  const currentId = useId();
  const newId = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [sessionNotice, setSessionNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const loadSessions = useCallback(async () => {
    try {
      const data = await api<{ sessions: SessionInfo[] }>("/api/account");
      setSessions(data.sessions);
    } catch (error) {
      setSessionNotice({ tone: "error", text: messageOf(error) });
      setSessions([]);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 10) {
      setNotice({ tone: "error", text: "Choose a password of at least 10 characters." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api("/api/account/password", { body: { currentPassword, newPassword } });
      setCurrentPassword("");
      setNewPassword("");
      setNotice({ tone: "success", text: "Your password was changed. Other devices were signed out." });
      void loadSessions();
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  const signOutOthers = async () => {
    setSigningOut(true);
    setSessionNotice(null);
    try {
      const { signedOut } = await api<{ signedOut: number }>("/api/account/sessions", { method: "DELETE" });
      setSessionNotice({ tone: "success", text: signedOut ? `${plural(signedOut, "other device")} signed out.` : "No other device was signed in." });
      await loadSessions();
    } catch (error) {
      setSessionNotice({ tone: "error", text: messageOf(error) });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-6">
      <Panel title="Password" description="Changing the password signs out every other device.">
        <form onSubmit={changePassword} className="grid max-w-xl gap-4">
          {notice ? (
            <Alert tone={notice.tone} onClose={() => setNotice(null)}>
              {notice.text}
            </Alert>
          ) : null}
          <Labelled label="Current password" htmlFor={currentId}>
            <PasswordInput id={currentId} value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" />
          </Labelled>
          <Labelled label="New password" htmlFor={newId}>
            <PasswordInput id={newId} value={newPassword} onChange={setNewPassword} autoComplete="new-password" />
            <PasswordStrength password={newPassword} />
          </Labelled>
          <div>
            <Button type="submit" loading={busy} disabled={!currentPassword || !newPassword}>
              Change password
            </Button>
          </div>
        </form>
      </Panel>

      <Panel
        title="Signed-in devices"
        description="Sessions end automatically after 30 days without use."
        actions={
          <Button variant="secondary" size="sm" onClick={signOutOthers} loading={signingOut} disabled={!sessions || sessions.length < 2}>
            Sign out other devices
          </Button>
        }
      >
        {sessionNotice ? (
          <Alert tone={sessionNotice.tone} className="mb-4" onClose={() => setSessionNotice(null)}>
            {sessionNotice.text}
          </Alert>
        ) : null}
        {sessions === null ? (
          <Spinner className="size-5 text-slate-400" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {sessions.map((session) => (
              <li key={session.id} className="flex items-center gap-3 py-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                  <Monitor className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                    {describeDevice(session.userAgent)}
                    {session.current ? <Badge tone="emerald">This device</Badge> : null}
                  </p>
                  <p className="text-xs text-slate-500">
                    Signed in {formatDateTime(session.createdAt)} · last active {formatDateTime(session.lastSeenAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

// --------------------------------------------------------------------------- API keys

interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export function ApiKeysPanel() {
  const nameId = useId();
  const [data, setData] = useState<{ keys: ApiKeyInfo[]; apiAccess: boolean } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<{ keys: ApiKeyInfo[]; apiAccess: boolean }>("/api/account/api-keys"));
    } catch (error) {
      setProblem(messageOf(error));
      setData({ keys: [], apiAccess: false });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    setCopied(false);
    try {
      const result = await api<{ name: string; key: string }>("/api/account/api-keys", { body: { name } });
      setCreated(result);
      setName("");
      await load();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (key: ApiKeyInfo) => {
    setProblem(null);
    try {
      await api(`/api/account/api-keys/${key.id}`, { method: "DELETE" });
      await load();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  const copy = async () => {
    if (!created) {
      return;
    }
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
    } catch {
      setProblem("The key could not be copied automatically. Select it and copy it by hand.");
    }
  };

  return (
    <Panel
      title="API keys"
      description={
        <>
          Use every tool from your own programs. See the{" "}
          <Link href="/api-docs" className="font-semibold text-brand-700 hover:underline">
            API reference
          </Link>
          .
        </>
      }
    >
      {data === null ? (
        <Spinner className="size-5 text-slate-400" />
      ) : !data.apiAccess ? (
        <Upsell title="API access is part of the Business plan">Create keys, upload files and run any of the 46 tools over HTTPS from scripts and back-end services.</Upsell>
      ) : (
        <div className="space-y-5">
          {problem ? (
            <Alert tone="error" onClose={() => setProblem(null)}>
              {problem}
            </Alert>
          ) : null}
          {created ? (
            <Alert tone="success" title={`“${created.name}” was created`} onClose={() => setCreated(null)}>
              <p>Copy the key now. It is shown only once and is not stored in readable form.</p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 select-all break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-slate-900 ring-1 ring-emerald-200">{created.key}</code>
                <button type="button" onClick={copy} className={buttonClass("secondary", "sm", "shrink-0")}>
                  {copied ? <Check className="size-4 text-emerald-600" aria-hidden /> : <Copy className="size-4" aria-hidden />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </Alert>
          ) : null}
          <form onSubmit={create} className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Labelled label="New key" htmlFor={nameId}>
                <input id={nameId} className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder="What will use this key? e.g. Invoice service" />
              </Labelled>
            </div>
            <Button type="submit" loading={busy}>
              <KeyRound className="size-4" aria-hidden /> Create key
            </Button>
          </form>
          {data.keys.length === 0 ? (
            <p className="text-sm text-slate-500">No active keys yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.keys.map((key) => (
                <li key={key.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{key.name}</p>
                    <p className="text-xs text-slate-500">
                      <code className="font-mono">{key.prefix}…</code> · created {formatDateTime(key.createdAt)} · {key.lastUsedAt ? `last used ${formatDateTime(key.lastUsedAt)}` : "never used"}
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => revoke(key)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}

// --------------------------------------------------------------------------- team

interface TeamInfo {
  canManage: boolean;
  seats: number;
  team: { id: string; name: string; members: Array<{ id: string; email: string; name: string; joinedAt: number }> } | null;
  memberOf: { name: string; owner: string | null } | null;
}

export function TeamPanel() {
  const { refresh } = useSession();
  const emailId = useId();
  const [data, setData] = useState<TeamInfo | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<TeamInfo>("/api/account/team"));
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
      setData({ canManage: false, seats: 0, team: null, memberOf: null });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ member: { email: string } }>("/api/account/team", { body: { email } });
      setNotice({ tone: "success", text: `${result.member.email} now has the Business limits.` });
      setEmail("");
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (memberId: string) => {
    setNotice(null);
    try {
      await api(`/api/account/team?member=${encodeURIComponent(memberId)}`, { method: "DELETE" });
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
    }
  };

  const leave = async () => {
    setNotice(null);
    try {
      await api("/api/account/team", { method: "DELETE" });
      await Promise.all([load(), refresh()]);
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) });
    }
  };

  const members = data?.team?.members ?? [];

  return (
    <Panel title="Team" description="Team members use the Business limits. One subscription covers everyone.">
      {data === null ? (
        <Spinner className="size-5 text-slate-400" />
      ) : (
        <div className="space-y-5">
          {notice ? (
            <Alert tone={notice.tone} onClose={() => setNotice(null)}>
              {notice.text}
            </Alert>
          ) : null}
          {data.memberOf ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-4">
              <p className="text-sm text-slate-700">
                You are a member of <strong className="text-slate-900">{data.memberOf.name}</strong>
                {data.memberOf.owner ? ` (managed by ${data.memberOf.owner})` : ""}.
              </p>
              <Button variant="secondary" size="sm" onClick={leave}>
                Leave team
              </Button>
            </div>
          ) : null}
          {data.canManage ? (
            <>
              <form onSubmit={add} className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Labelled label="Add a member" htmlFor={emailId}>
                    <input id={emailId} type="email" className="input" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} placeholder="colleague@example.com" required />
                  </Labelled>
                </div>
                <Button type="submit" loading={busy} disabled={members.length >= data.seats}>
                  <UserPlus className="size-4" aria-hidden /> Add member
                </Button>
              </form>
              <p className="text-xs text-slate-500">
                {members.length} of {plural(data.seats, "seat")} used. The person needs an account with this e-mail address first.
              </p>
              {members.length ? (
                <ul className="divide-y divide-slate-100">
                  {members.map((member) => (
                    <li key={member.id} className="flex items-center gap-3 py-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-bold uppercase text-brand-800">{(member.name || member.email).slice(0, 1)}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-slate-900">{member.name || member.email}</p>
                        <p className="truncate text-xs text-slate-500">
                          {member.email} · joined {formatDateTime(member.joinedAt)}
                        </p>
                      </div>
                      <IconButton label={`Remove ${member.email}`} onClick={() => remove(member.id)}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : !data.memberOf ? (
            <Upsell title="Teams are part of the Business plan">Add colleagues to your subscription so everyone works with the same high limits on one bill.</Upsell>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
