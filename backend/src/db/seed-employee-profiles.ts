/**
 * Employee profile seed for the Knowvya demo business.
 *
 * Gives EVERY existing user of the business a COMPLETE profile so the demo
 * logins skip the onboarding wizard. Idempotent: rows use ids prefixed
 * "demo-kv-prof-<userId>", users are processed in a stable order (createdAt,
 * id) so employee codes (KV-0001...) never shuffle, and an existing profile is
 * only back-filled where a field is empty (never overwrites real edits).
 *
 * Exported for the combined seed runner:  await run(db, "knowvya-business-01")
 */
import { asc, eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { employeeProfiles, teamMembers, teams, users } from "./schema.ts";

const PROFILE_ID_PREFIX = "demo-kv-prof-";
const DAY = 24 * 60 * 60 * 1000;

interface Place {
  city: string;
  state: string;
  pincode: string;
  street: string;
}

const PLACES: Place[] = [
  { city: "Kochi", state: "Kerala", pincode: "682016", street: "14/221, Panampilly Nagar" },
  { city: "Thiruvananthapuram", state: "Kerala", pincode: "695004", street: "TC 25/1783, Kowdiar Road" },
  { city: "Kozhikode", state: "Kerala", pincode: "673001", street: "House 7, Mavoor Road" },
  { city: "Thrissur", state: "Kerala", pincode: "680001", street: "Puthenpalli Lane, Swaraj Round" },
  { city: "Coimbatore", state: "Tamil Nadu", pincode: "641012", street: "56, Race Course Road" },
  { city: "Chennai", state: "Tamil Nadu", pincode: "600020", street: "21, Besant Nagar 2nd Avenue" },
  { city: "Madurai", state: "Tamil Nadu", pincode: "625002", street: "8, KK Nagar Main Road" },
  { city: "Kollam", state: "Kerala", pincode: "691001", street: "Kadappakada Junction, Flat 3B" },
];

const EMERGENCY: Array<{ name: string; relation: string }> = [
  { name: "Suresh Menon", relation: "Father" },
  { name: "Lakshmi Nair", relation: "Mother" },
  { name: "Arun Kumar", relation: "Brother" },
  { name: "Divya Varghese", relation: "Spouse" },
  { name: "Ramesh Iyer", relation: "Father" },
  { name: "Meena Krishnan", relation: "Sister" },
  { name: "Joseph Thomas", relation: "Father" },
  { name: "Anitha Pillai", relation: "Mother" },
];

const GENDERS = ["female", "male", "female", "male", "male", "female", "male", "female"];

const DESIGNATION_BY_ROLE: Record<string, string> = {
  super_admin: "Managing Director",
  hr_manager: "HR Manager",
  team_lead: "Team Lead",
  employee: "Recruitment Executive",
};

const DESIGNATION_BY_TEAM: Record<string, string> = {
  recruitment: "Senior Recruiter",
  sales: "Business Development Executive",
  "client success": "Client Success Associate",
  operations: "Operations Executive",
};

const DEPARTMENT_BY_ROLE: Record<string, string> = {
  super_admin: "Management",
  hr_manager: "Human Resources",
  team_lead: "Recruitment",
  employee: "Recruitment",
};

const BLOOD_GROUPS = ["O+", "B+", "A+", "AB+", "O-", "A-", "B-", "AB-"];
const MARITAL = ["Single", "Married", "Single", "Married", "Single", "Married"];
const QUALIFICATIONS = ["MBA (HR)", "B.Com", "BBA", "MBA (Marketing)", "B.Tech", "MSW", "B.Sc", "MCA"];
const EMPLOYMENT_TYPES = ["full_time", "full_time", "full_time", "contract", "full_time", "intern", "part_time", "full_time"];
const WORK_LOCATIONS = ["Kochi Office", "Remote", "Coimbatore Office", "Hybrid - Kochi", "Chennai Office"];
const SKILLS = [
  "Talent sourcing, Boolean search, Screening",
  "Negotiation, Client handling, CRM",
  "Interview coordination, Excel, Communication",
  "Payroll basics, Onboarding, Policy drafting",
  "Lead generation, Cold outreach, Presentations",
];
const PREVIOUS_EMPLOYERS = ["Randstad India", "TeamLease Services", "Quess Corp", "Infosys BPM", "Naukri (Info Edge)", "Freshers"];

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export async function run(db: Db, businessId: string): Promise<void> {
  const userRows = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.businessId, businessId))
    .orderBy(asc(users.createdAt), asc(users.id));

  const memberships = await db
    .select({ userId: teamMembers.userId, teamName: teams.name })
    .from(teamMembers)
    .innerJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(eq(teamMembers.businessId, businessId));
  const teamByUser = new Map<string, string>();
  for (const m of memberships) if (!teamByUser.has(m.userId)) teamByUser.set(m.userId, m.teamName);

  const existing = await db
    .select()
    .from(employeeProfiles)
    .where(eq(employeeProfiles.businessId, businessId));
  const existingByUser = new Map(existing.map((p) => [p.userId, p]));
  // Never hand out a code another profile already holds.
  const usedCodes = new Set(existing.map((p) => p.employeeCode).filter((c): c is string => !!c));

  const now = Date.now();
  let codeSeq = 0;
  const nextCode = (): string => {
    do codeSeq++;
    while (usedCodes.has(`KV-${String(codeSeq).padStart(4, "0")}`));
    const code = `KV-${String(codeSeq).padStart(4, "0")}`;
    usedCodes.add(code);
    return code;
  };

  for (const [i, u] of userRows.entries()) {
    const place = PLACES[i % PLACES.length]!;
    const emergency = EMERGENCY[i % EMERGENCY.length]!;
    const teamName = teamByUser.get(u.id)?.toLowerCase();
    const designation =
      u.role === "employee" && teamName && DESIGNATION_BY_TEAM[teamName]
        ? DESIGNATION_BY_TEAM[teamName]!
        : (DESIGNATION_BY_ROLE[u.role] ?? "Executive");
    // Joined between ~1 month and ~2 years ago, spread by user order.
    const joinedDaysAgo = 700 - ((i * 97) % 670);
    const age = 24 + ((i * 5) % 14);
    const dob = new Date(Date.UTC(new Date(now).getUTCFullYear() - age, (i * 5) % 12, 3 + ((i * 7) % 24)));

    const seeded = {
      phone: `+91${9400100000 + i * 7919}`,
      dateOfBirth: isoDate(dob),
      gender: GENDERS[i % GENDERS.length]!,
      addressLine: place.street,
      city: place.city,
      state: place.state,
      pincode: place.pincode,
      emergencyContactName: emergency.name,
      emergencyContactPhone: `+91${9400200000 + i * 6101}`,
      emergencyContactRelation: emergency.relation,
      designation,
      department: teamName
        ? teamName.replace(/\b\w/g, (c) => c.toUpperCase())
        : (DEPARTMENT_BY_ROLE[u.role] ?? "Operations"),
      joiningDate: isoDate(new Date(now - joinedDaysAgo * DAY)),
      alternatePhone: `+91${9400300000 + i * 4817}`,
      personalEmail: `employee${i + 1}.personal@example.com`,
      bloodGroup: BLOOD_GROUPS[i % BLOOD_GROUPS.length]!,
      maritalStatus: MARITAL[i % MARITAL.length]!,
      qualification: QUALIFICATIONS[i % QUALIFICATIONS.length]!,
      yearsOfExperience: 1 + ((i * 3) % 12),
      employmentType: EMPLOYMENT_TYPES[i % EMPLOYMENT_TYPES.length]!,
      workLocation: WORK_LOCATIONS[i % WORK_LOCATIONS.length]!,
      skills: SKILLS[i % SKILLS.length]!,
      linkedinUrl: `https://www.linkedin.com/in/knowvya-demo-${i + 1}`,
      previousEmployer: PREVIOUS_EMPLOYERS[i % PREVIOUS_EMPLOYERS.length]!,
      noticePeriodDays: [0, 15, 30, 45, 60, 90][i % 6]!,
    };

    const current = existingByUser.get(u.id);
    if (!current) {
      await db
        .insert(employeeProfiles)
        .values({
          id: `${PROFILE_ID_PREFIX}${u.id}`,
          businessId,
          userId: u.id,
          employeeCode: nextCode(),
          ...seeded,
          profileCompletedAt: new Date(now - joinedDaysAgo * DAY),
        })
        .onConflictDoNothing();
      continue;
    }

    // Back-fill only the empty fields of an existing profile.
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(seeded)) {
      const cur = (current as Record<string, unknown>)[k];
      if (cur === null || cur === undefined || cur === "") patch[k] = v;
    }
    if (!current.employeeCode) patch.employeeCode = nextCode();
    if (!current.profileCompletedAt) patch.profileCompletedAt = new Date();
    if (Object.keys(patch).length > 0) {
      await db.update(employeeProfiles).set(patch).where(eq(employeeProfiles.id, current.id));
    }
  }
}
