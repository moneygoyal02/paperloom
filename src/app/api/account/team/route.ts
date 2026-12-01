import type { NextRequest } from "next/server";

import { normalizeEmail, requireUser } from "@/server/auth";
import { newId } from "@/server/crypto";
import { addTeamMember, findMembership, findTeamByOwner, findUserByEmail, findUserById, insertTeam, listTeamMembers, removeTeamMember } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";
import { limitsFor } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/account/team - the team you own, or the team you belong to. */
export const GET = route(async (request: NextRequest) => {
  await enter(request, "read");
  const identity = await requireUser(request);
  const seats = limitsFor(identity.user.plan).teamSeats;
  const team = findTeamByOwner(identity.user.id);
  const membership = findMembership(identity.user.id);
  return json({
    canManage: seats > 0,
    seats,
    team: team ? { id: team.id, name: team.name, members: listTeamMembers(team.id).map((member) => ({ id: member.user_id, email: member.email, name: member.name, joinedAt: member.created_at })) } : null,
    memberOf: membership ? { name: membership.team_name, owner: findUserById(membership.owner_id)?.email ?? null } : null,
  });
});

/** POST /api/account/team { email } - add an existing account to your team (Business plan). */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const seats = limitsFor(identity.user.plan).teamSeats;
  if (seats <= 0) {
    throw new ApiError(402, "PLAN_REQUIRED", "Teams are part of the Business plan.", { requiredPlan: "business" });
  }
  const body = await readJson(request, 16 * 1024);
  const email = normalizeEmail(body.email);
  const member = findUserByEmail(email);
  if (!member) {
    throw new ApiError(404, "USER_NOT_FOUND", "No account uses this e-mail address. Ask your colleague to sign up first.");
  }
  if (member.id === identity.user.id) {
    throw new ApiError(400, "INVALID_REQUEST", "You are already the owner of this team.");
  }
  if (findMembership(member.id)) {
    throw new ApiError(409, "ALREADY_IN_TEAM", "This person already belongs to a team.");
  }
  let team = findTeamByOwner(identity.user.id);
  if (!team) {
    insertTeam({ id: newId(), ownerId: identity.user.id, name: typeof body.teamName === "string" && body.teamName.trim() ? body.teamName.trim().slice(0, 80) : `${identity.user.name || identity.user.email}'s team` });
    team = findTeamByOwner(identity.user.id)!;
  }
  if (listTeamMembers(team.id).length >= seats) {
    throw new ApiError(400, "TEAM_FULL", `Your plan includes ${seats} team members.`);
  }
  addTeamMember(team.id, member.id);
  return json({ added: true, member: { id: member.id, email: member.email, name: member.name } }, 201);
});

/** DELETE /api/account/team?member=<userId> - remove a member (owner), or leave the team (member, without the parameter). */
export const DELETE = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const memberId = new URL(request.url).searchParams.get("member");
  if (memberId) {
    const team = findTeamByOwner(identity.user.id);
    if (!team || !removeTeamMember(team.id, memberId)) {
      throw new ApiError(404, "NOT_FOUND", "This person is not a member of your team.");
    }
    return json({ removed: true });
  }
  const membership = findMembership(identity.user.id);
  if (!membership) {
    throw new ApiError(404, "NOT_FOUND", "You are not a member of a team.");
  }
  removeTeamMember(membership.team_id, identity.user.id);
  return json({ left: true });
});
