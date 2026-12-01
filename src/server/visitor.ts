/**
 * Who is making this request. There are no accounts: every caller is an anonymous
 * visitor, recognised by a random identifier in an HttpOnly cookie. The identifier
 * exists for one purpose - uploads and results stay private to the browser that
 * created them.
 */
import { cookies } from "next/headers";

import { getConfig } from "./config";
import { newId } from "./crypto";

export const VISITOR_COOKIE = "pl_visitor";
/** The cookie outlives the files it gives access to, and is renewed whenever the site is used. */
const VISITOR_DAYS = 7;

export interface Visitor {
  /** Null until the browser has been given its cookie. */
  id: string | null;
}

/** A visitor that certainly has a cookie: the caller of a request that creates something. */
export interface KnownVisitor extends Visitor {
  id: string;
}

/**
 * Resolve the caller. With ``create`` a caller without a cookie is given one, and an
 * existing cookie is renewed.
 */
export async function getVisitor(options: { create: true }): Promise<KnownVisitor>;
export async function getVisitor(options?: { create?: boolean }): Promise<Visitor>;
export async function getVisitor(options: { create?: boolean } = {}): Promise<Visitor> {
  const jar = await cookies();
  let id = jar.get(VISITOR_COOKIE)?.value ?? null;
  if (id && !/^[a-f0-9]{32}$/.test(id)) {
    id = null;
  }
  if (options.create) {
    id ??= newId();
    jar.set(VISITOR_COOKIE, id, {
      httpOnly: true,
      sameSite: "lax",
      secure: getConfig().appUrl.startsWith("https://"),
      path: "/",
      maxAge: VISITOR_DAYS * 24 * 60 * 60,
    });
  }
  return { id };
}

/** True when the row was created by this browser. */
export function ownedBy(row: { visitor_id: string }, visitor: Visitor): boolean {
  return Boolean(visitor.id) && row.visitor_id === visitor.id;
}
