import assert from "node:assert/strict";
import test from "node:test";
import "dotenv/config";
import { buildServer } from "../src/index.ts";
import { sql } from "../src/db/index.ts";

test("Kanban team scoping & role permissions", async (t) => {
  const app = await buildServer();
  await app.ready();

  t.after(async () => {
    await app.close();
    await sql.end({ timeout: 2 });
  });

  const loginAs = async (email: string, password: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password },
    });
    assert.equal(res.statusCode, 200, `Login failed for ${email}: ${res.body}`);
    const body = res.json() as { token: string; user: { id: string; role: string } };
    return body;
  };

  const admin = await loginAs("admin@knowvya.com", "admin123");
  const hr = await loginAs("hr@knowvya.com", "hr123456");
  const lead = await loginAs("lead@knowvya.com", "lead1234");
  const emp = await loginAs("emp@knowvya.com", "emp12345");

  // 1. Super Admin & HR Manager see all 4 teams
  const adminTeams = await app.inject({
    method: "GET",
    url: "/teams",
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(adminTeams.statusCode, 200);
  const allTeams = (adminTeams.json() as { teams: Array<{ id: string; name: string; boardId: string }> }).teams;
  assert.ok(allTeams.length >= 4, `Expected >=4 teams, got ${allTeams.length}`);

  const hrTeams = await app.inject({
    method: "GET",
    url: "/teams",
    headers: { authorization: `Bearer ${hr.token}` },
  });
  assert.equal(hrTeams.statusCode, 200);
  assert.equal((hrTeams.json() as { teams: unknown[] }).teams.length, allTeams.length);

  // 2. Team Lead (lead@knowvya.com) ONLY sees Recruitment, NOT Sales
  const leadTeamsRes = await app.inject({
    method: "GET",
    url: "/teams",
    headers: { authorization: `Bearer ${lead.token}` },
  });
  assert.equal(leadTeamsRes.statusCode, 200);
  const leadTeams = (leadTeamsRes.json() as { teams: Array<{ id: string; name: string }> }).teams;
  assert.equal(leadTeams.length, 1);
  assert.equal(leadTeams[0]?.name, "Recruitment");

  const salesTeam = allTeams.find((x) => x.name === "Sales");
  assert.ok(salesTeam, "Sales team must exist");

  // Team Lead requesting Sales board, cards, or workload -> 403
  const leadSalesBoard = await app.inject({
    method: "GET",
    url: `/boards?teamId=${salesTeam.id}`,
    headers: { authorization: `Bearer ${lead.token}` },
  });
  assert.equal(leadSalesBoard.statusCode, 403);

  const leadSalesCards = await app.inject({
    method: "GET",
    url: `/boards/${salesTeam.boardId}/cards?columnId=demo-kv-col-sales-todo`,
    headers: { authorization: `Bearer ${lead.token}` },
  });
  assert.equal(leadSalesCards.statusCode, 403);

  const leadSalesWorkload = await app.inject({
    method: "GET",
    url: `/tasks/workload?teamId=${salesTeam.id}`,
    headers: { authorization: `Bearer ${lead.token}` },
  });
  assert.equal(leadSalesWorkload.statusCode, 403);

  // 3. Employee: cannot access Sales board (403), cannot access /tasks/workload (403)
  const empSalesBoard = await app.inject({
    method: "GET",
    url: `/boards?teamId=${salesTeam.id}`,
    headers: { authorization: `Bearer ${emp.token}` },
  });
  assert.equal(empSalesBoard.statusCode, 403);

  const empWorkload = await app.inject({
    method: "GET",
    url: "/tasks/workload",
    headers: { authorization: `Bearer ${emp.token}` },
  });
  assert.equal(empWorkload.statusCode, 403);

  // Employee cannot modify another user's task
  const recTeam = allTeams.find((x) => x.name === "Recruitment")!;
  const recCardsRes = await app.inject({
    method: "GET",
    url: `/boards/${recTeam.boardId}/cards?columnId=demo-kv-col-recruitment-todo&limit=25`,
    headers: { authorization: `Bearer ${lead.token}` },
  });
  assert.equal(recCardsRes.statusCode, 200);
  const cards = (recCardsRes.json() as { cards: Array<{ id: string; assignedToUserId: string | null }> }).cards;
  const otherCard = cards.find((c) => c.assignedToUserId !== emp.user.id);
  if (otherCard) {
    const empPatchOther = await app.inject({
      method: "PATCH",
      url: `/tasks/${otherCard.id}`,
      headers: { authorization: `Bearer ${emp.token}` },
      payload: { title: "Hacked" },
    });
    assert.equal(empPatchOther.statusCode, 403);
  }
});
