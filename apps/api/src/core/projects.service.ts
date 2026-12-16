import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { schema, type DB } from '../db';
import { DB_TOKEN, bad, fail, forbidden, notFound, str, type MemberRow } from './base';
import { cleanId, uid } from '../domain/logic';
import { readCos, googleFileId, CosError } from './cos';
import { DriveService } from '../drive/drive.service';
import { DriveError } from '../drive/google';
import { DIVISIONS } from '../domain/types';
import type { Brief, BudgetBlock, BudgetLine, KickoffTeam, Project, ProjectSummary, ResourceGap } from '../domain/types';

type ProjectRow = typeof schema.projects.$inferSelect;
type B = Record<string, unknown>;

const BLOCKS: BudgetBlock[] = ['team', 'variable', 'fixed', 'indirect'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 60;
/** Rp 100 billion: a sanity cap on any one amount. */
const MAX_RP = 100_000_000_000;

export const emptyBrief = (): Brief => ({ scope: '', deliverables: [], kpis: [], roles: [], checklist: [], links: [] });

function rows<T>(raw: unknown, map: (x: B) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_ROWS).map((x) => (x && typeof x === 'object' ? map(x as B) : null)).filter((x): x is T => !!x);
}

function cleanUrl(v: unknown): string {
  const s = str(v, 1000).trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch {
    return '';
  }
}

export function cleanBrief(raw: unknown): Brief {
  const b = (raw && typeof raw === 'object' ? raw : {}) as B;
  return {
    scope: str(b.scope, 5000),
    deliverables: rows(b.deliverables, (x) => {
      const item = str(x.item, 200).trim();
      return item ? { id: cleanId(x.id, 'd-'), item, perMonth: str(x.perMonth, 40).trim(), total: str(x.total, 40).trim() } : null;
    }),
    kpis: rows(b.kpis, (x) => {
      const metric = str(x.metric, 200).trim();
      return metric ? { id: cleanId(x.id, 'k-'), metric, now: str(x.now, 60).trim(), target: str(x.target, 60).trim() } : null;
    }),
    roles: rows(b.roles, (x) => {
      const role = str(x.role, 120).trim();
      return role ? { id: cleanId(x.id, 'r-'), role, person: str(x.person, 120).trim() } : null;
    }),
    checklist: rows(b.checklist, (x) => {
      const item = str(x.item, 200).trim();
      return item ? { id: cleanId(x.id, 'c-'), item, done: x.done === true } : null;
    }),
    links: rows(b.links, (x) => {
      const url = cleanUrl(x.url);
      return url ? { id: cleanId(x.id, 'a-'), label: str(x.label, 120).trim() || url, url } : null;
    }),
  };
}

function rupiah(v: unknown, what: string): number {
  // Rupiah are whole numbers, so dots and commas in text are thousand separators: "4.500.000" and "4,500,000".
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? (/-/.test(v) ? -1 : Number(v.replace(/[^\d]/g, ''))) : 0;
  if (!Number.isFinite(n) || n < 0 || n > MAX_RP) throw bad(`${what} must be an amount in rupiah`);
  return Math.round(n);
}

interface Who {
  me: MemberRow;
  admin: boolean;
  moneyList: boolean;
}

/**
 * Client projects: BD hands a signed deal to the executing team.
 *
 * Who sees a project: owners and admins, people on the money list (Finance, BD), and the project's
 * BD lead, executing lead and kickoff team leads. Guests never.
 * Who sees the quotation price: owners, admins, the money list and the project's BD lead. Everyone else
 * gets the project without the quote.
 * The budget: BD (or the executing lead) drafts lines, someone submits, an owner or admin approves and it
 * locks. A locked budget does not change here.
 */
@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB_TOKEN) private db: DB,
    private drive: DriveService,
  ) {}

  /** Guests see only the projects they lead or confirm for, never money. */
  private async who(me: MemberRow): Promise<Who> {
    const [st] = await this.db.select().from(schema.projectSettings).where(eq(schema.projectSettings.workspaceId, me.workspaceId));
    return { me, admin: me.role === 'owner' || me.role === 'admin', moneyList: me.role !== 'guest' && !!st?.moneyViewers.includes(me.id) };
  }

  private async teams(projectIds: string[]) {
    if (!projectIds.length) return [];
    return this.db.select().from(schema.projectTeams).where(inArray(schema.projectTeams.projectId, projectIds)).orderBy(asc(schema.projectTeams.position));
  }

  private involved(w: Who, p: ProjectRow, leads: (string | null)[]) {
    return w.admin || w.moneyList || p.bdLeadId === w.me.id || p.execLeadId === w.me.id || leads.includes(w.me.id);
  }

  private perms(w: Who, p: ProjectRow, teams: { id: string; leadId: string | null }[]) {
    const office = w.admin || w.moneyList || p.bdLeadId === w.me.id;
    const exec = p.execLeadId === w.me.id;
    return {
      seeMoney: office,
      editBrief: office,
      editBudget: p.budgetStatus === 'draft' && (office || exec),
      approveBudget: w.admin && p.budgetStatus === 'submitted',
      admin: w.admin,
      confirmFor: teams.filter((t) => w.admin || exec || t.leadId === w.me.id).map((t) => t.id),
    };
  }

  private async load(me: MemberRow, id: string) {
    const w = await this.who(me);
    const [p] = await this.db.select().from(schema.projects).where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, me.workspaceId)));
    if (!p) throw notFound('That project does not exist');
    const teams = await this.teams([p.id]);
    if (!this.involved(w, p, teams.map((t) => t.leadId))) throw notFound('That project does not exist');
    return { w, p, teams, can: this.perms(w, p, teams) };
  }

  private log(projectId: string, actorId: string, action: string, detail?: Record<string, unknown>) {
    return this.db.insert(schema.projectEvents).values({ id: uid('pe-'), projectId, actorId, action, detail: detail ?? null });
  }

  private summary(p: ProjectRow, teams: { status: string }[], openGaps: number): ProjectSummary {
    return {
      id: p.id,
      client: p.client,
      name: p.name,
      kind: p.kind,
      stage: p.stage,
      startMonth: p.startMonth,
      months: p.months,
      kickoffDate: p.kickoffDate,
      budgetStatus: p.budgetStatus,
      openGaps,
      confirmed: teams.filter((t) => t.status !== 'pending').length,
      teams: teams.length,
    };
  }

  async list(me: MemberRow): Promise<{ projects: ProjectSummary[]; canCreate: boolean; canManageMoneyList: boolean; divisions: Record<string, string> }> {
    const w = await this.who(me);
    const [st] = await this.db.select({ divisions: schema.projectSettings.divisions }).from(schema.projectSettings).where(eq(schema.projectSettings.workspaceId, me.workspaceId));
    const all = await this.db.select().from(schema.projects).where(eq(schema.projects.workspaceId, me.workspaceId)).orderBy(asc(schema.projects.client), asc(schema.projects.name));
    const teams = await this.teams(all.map((p) => p.id));
    const gaps = all.length ? await this.db.select({ projectId: schema.projectGaps.projectId }).from(schema.projectGaps).where(and(inArray(schema.projectGaps.projectId, all.map((p) => p.id)), eq(schema.projectGaps.status, 'open'))) : [];
    const mine = all.filter((p) => this.involved(w, p, teams.filter((t) => t.projectId === p.id).map((t) => t.leadId)));
    return {
      projects: mine.map((p) => this.summary(p, teams.filter((t) => t.projectId === p.id), gaps.filter((g) => g.projectId === p.id).length)),
      canCreate: w.admin || w.moneyList,
      canManageMoneyList: w.admin,
      // Who belongs to which division, to narrow the people pickers. Not secret: only names a division.
      divisions: me.role === 'guest' ? {} : (st?.divisions ?? {}),
    };
  }

  async get(me: MemberRow, id: string): Promise<Project> {
    const { p, teams, can } = await this.load(me, id);
    const [gaps, lines, events] = await Promise.all([
      this.db.select().from(schema.projectGaps).where(eq(schema.projectGaps.projectId, p.id)).orderBy(asc(schema.projectGaps.createdAt)),
      this.db.select().from(schema.budgetLines).where(eq(schema.budgetLines.projectId, p.id)).orderBy(asc(schema.budgetLines.position)),
      this.db.select().from(schema.projectEvents).where(eq(schema.projectEvents.projectId, p.id)).orderBy(desc(schema.projectEvents.at)).limit(50),
    ]);
    const outLines: BudgetLine[] = lines.map((l) => {
      const planned = Math.round(l.unitCost * l.qty);
      return { id: l.id, block: l.block, team: l.team, item: l.item, unitCost: l.unitCost, qty: l.qty, unit: l.unit, planned, committed: 0, actual: 0, remaining: planned };
    });
    const outTeams: KickoffTeam[] = teams.map((t) => ({ id: t.id, team: t.team, leadId: t.leadId, status: t.status, confirmedBy: t.confirmedBy, confirmedAt: t.confirmedAt }));
    const outGaps: ResourceGap[] = gaps.map((g) => ({ id: g.id, role: g.role, plan: g.plan, status: g.status, raisedBy: g.raisedBy, createdAt: g.createdAt, closedAt: g.closedAt }));
    return {
      ...this.summary(p, teams, gaps.filter((g) => g.status === 'open').length),
      bdLeadId: p.bdLeadId,
      execLeadId: p.execLeadId,
      spaceId: p.spaceId,
      brief: p.brief,
      kickoff: outTeams,
      gaps: outGaps,
      lines: outLines,
      budgetSource: p.budgetSource,
      budgetNote: p.budgetNote,
      budgetSubmittedBy: p.budgetSubmittedBy,
      budgetApprovedBy: p.budgetApprovedBy,
      budgetApprovedAt: p.budgetApprovedAt,
      ...(can.seeMoney ? { quote: { number: p.quoteNo, version: p.quoteVersion, date: p.quoteDate, amount: p.quoteAmount, vatRate: p.vatRate } } : {}),
      can,
      events: events.map((e) => ({ id: e.id, actorId: e.actorId, action: e.action, at: e.at })),
    };
  }

  private async memberId(ws: string, v: unknown): Promise<string | null> {
    const id = str(v, 64);
    if (!id) return null;
    const [m] = await this.db.select({ id: schema.members.id, role: schema.members.role }).from(schema.members).where(and(eq(schema.members.id, id), eq(schema.members.workspaceId, ws)));
    if (!m) throw bad('That person is not in this workspace');
    return m.id;
  }

  /** The editable facts of a project, from a create or update body. Only keys present are returned. */
  private async fields(me: MemberRow, raw: B, seeMoney: boolean) {
    const set: Partial<typeof schema.projects.$inferInsert> = {};
    if ('stage' in raw) {
      if (me.role !== 'owner' && me.role !== 'admin') throw forbidden('Only owners and admins can close or reopen a project');
      if (raw.stage !== 'running' && raw.stage !== 'closed') throw bad('A project can be set to running or closed');
      set.stage = raw.stage;
    }
    if ('client' in raw) set.client = str(raw.client, 120).trim() || undefined;
    if ('name' in raw) set.name = str(raw.name, 120).trim() || undefined;
    if ('kind' in raw) {
      if (raw.kind !== 'retainer' && raw.kind !== 'oneoff') throw bad('A project is a retainer or a one-off');
      set.kind = raw.kind;
    }
    if ('startMonth' in raw) {
      if (!MONTH.test(String(raw.startMonth))) throw bad('Start month must look like 2026-12');
      set.startMonth = String(raw.startMonth);
    }
    if ('months' in raw) {
      const n = Number(raw.months);
      if (!Number.isInteger(n) || n < 1 || n > 60) throw bad('Months must be between 1 and 60');
      set.months = n;
    }
    if ('kickoffDate' in raw) {
      const d = str(raw.kickoffDate, 10);
      if (d && !DAY.test(d)) throw bad('Kickoff date must look like 2026-12-18');
      set.kickoffDate = d || null;
    }
    if ('bdLeadId' in raw) set.bdLeadId = await this.memberId(me.workspaceId, raw.bdLeadId);
    if ('execLeadId' in raw) set.execLeadId = await this.memberId(me.workspaceId, raw.execLeadId);
    if ('spaceId' in raw) {
      const sid = str(raw.spaceId, 64);
      if (sid) {
        const [sp] = await this.db.select({ id: schema.spaces.id }).from(schema.spaces).where(and(eq(schema.spaces.id, sid), eq(schema.spaces.workspaceId, me.workspaceId)));
        if (!sp) throw bad('That space does not exist');
      }
      set.spaceId = sid || null;
    }
    if ('brief' in raw) set.brief = cleanBrief(raw.brief);
    if ('quote' in raw) {
      if (!seeMoney) throw forbidden('Only management, Finance and the BD lead can change the quotation');
      const q = (raw.quote && typeof raw.quote === 'object' ? raw.quote : {}) as B;
      if ('number' in q) set.quoteNo = str(q.number, 60).trim();
      if ('version' in q) set.quoteVersion = str(q.version, 40).trim();
      if ('date' in q) {
        const d = str(q.date, 10);
        if (d && !DAY.test(d)) throw bad('Quotation date must look like 2026-12-02');
        set.quoteDate = d;
      }
      if ('amount' in q) set.quoteAmount = rupiah(q.amount, 'The quotation amount');
      if ('vatRate' in q) {
        const v = Number(q.vatRate);
        if (!Number.isFinite(v) || v < 0 || v > 50) throw bad('VAT must be a percentage');
        set.vatRate = v;
      }
    }
    return set;
  }

  private async saveRow(id: string, set: Partial<typeof schema.projects.$inferInsert>) {
    try {
      await this.db.update(schema.projects).set(set).where(eq(schema.projects.id, id));
    } catch (e) {
      if (String((e as Error).message).includes('projects_ws_quote') || String((e as { cause?: Error }).cause?.message).includes('projects_ws_quote')) throw fail(409, 'Another project already uses that quotation number and version');
      throw e;
    }
  }

  async create(me: MemberRow, raw: B) {
    const w = await this.who(me);
    if (!w.admin && !w.moneyList) throw forbidden('Only management, Finance and BD can start a client project');
    const set = await this.fields(me, raw, true);
    if (!set.client || !set.name) throw bad('Give the client and the project a name');
    const id = uid('pj-');
    await this.db.insert(schema.projects).values({
      id,
      workspaceId: me.workspaceId,
      client: set.client,
      name: set.name,
      kind: set.kind ?? 'retainer',
      startMonth: set.startMonth ?? new Date().toISOString().slice(0, 7),
      months: set.months ?? 1,
      brief: set.brief ?? emptyBrief(),
      createdBy: me.id,
      bdLeadId: set.bdLeadId ?? me.id,
    });
    const { client: _c, name: _n, kind: _k, startMonth: _s, months: _m, brief: _b, bdLeadId: _l, ...rest } = set;
    if (Object.keys(rest).length) await this.saveRow(id, rest);
    await this.log(id, me.id, 'created the project');
    return { id };
  }

  async update(me: MemberRow, id: string, raw: B) {
    const { p, can } = await this.load(me, id);
    if (!can.editBrief) throw forbidden('Only management, Finance and the BD lead can change the brief');
    const set = await this.fields(me, raw, can.seeMoney);
    if (!Object.keys(set).length) return { ok: true };
    await this.saveRow(p.id, set);
    if (set.stage && set.stage !== p.stage && (p.stage === 'brief' || p.stage === 'kickoff')) throw bad('Kickoff is not finished yet');
    const what = Object.keys(set).map((k) => (k.startsWith('quote') || k === 'vatRate' ? 'quotation' : k === 'brief' ? 'brief' : k === 'stage' ? 'stage' : 'details'));
    await this.log(p.id, me.id, set.stage && set.stage !== p.stage ? (set.stage === 'closed' ? 'closed the project' : 'reopened the project') : `changed the ${[...new Set(what)].join(' and ')}`);
    return { ok: true };
  }

  async remove(me: MemberRow, id: string) {
    const { w, p } = await this.load(me, id);
    if (!w.admin) throw forbidden('Only owners and admins can delete a project');
    for (const t of [schema.projectTeams, schema.projectGaps, schema.budgetLines, schema.projectEvents]) await this.db.delete(t).where(eq(t.projectId, p.id));
    await this.db.delete(schema.projects).where(eq(schema.projects.id, p.id));
    return { ok: true };
  }

  /** BD says the brief is complete: the teams can now confirm. */
  async ready(me: MemberRow, id: string) {
    const { p, teams, can } = await this.load(me, id);
    if (!can.editBrief) throw forbidden('Only management, Finance and the BD lead can hand over a project');
    if (p.stage !== 'brief') throw bad('This project has already been handed over');
    if (!p.brief.deliverables.length) throw bad('Add the deliverables before handing over');
    if (!teams.length) throw bad('Add the executing teams before handing over');
    if (!p.execLeadId) throw bad('Choose the executing lead before handing over');
    await this.db.update(schema.projects).set({ stage: 'kickoff' }).where(eq(schema.projects.id, p.id));
    await this.log(p.id, me.id, 'handed the project over for kickoff');
    return { ok: true };
  }

  /** Set the executing teams. Confirmations stay with teams that keep their id. */
  async setTeams(me: MemberRow, id: string, raw: unknown) {
    const { w, p, teams, can } = await this.load(me, id);
    if (!can.editBrief) throw forbidden('Only management, Finance and the BD lead can choose the teams');
    if ((p.stage === 'running' || p.stage === 'closed') && !w.admin) throw bad('Kickoff is finished; only owners and admins can change the teams now');
    const input = Array.isArray(raw) ? raw.slice(0, 20) : [];
    const keep = new Map(teams.map((t) => [t.id, t]));
    const next: (typeof schema.projectTeams.$inferInsert)[] = [];
    for (const [i, x] of input.entries()) {
      const r = (x ?? {}) as B;
      const team = str(r.team, 80).trim();
      if (!team) continue;
      const old = keep.get(str(r.id, 64));
      const leadId = await this.memberId(me.workspaceId, r.leadId);
      const status = r.status === 'na' ? 'na' : old && old.status !== 'na' ? old.status : 'pending';
      next.push({ id: old?.id ?? uid('pt-'), projectId: p.id, team, leadId, status, confirmedBy: status === 'confirmed' ? old!.confirmedBy : null, confirmedAt: status === 'confirmed' ? old!.confirmedAt : null, position: i });
    }
    await this.db.delete(schema.projectTeams).where(eq(schema.projectTeams.projectId, p.id));
    if (next.length) await this.db.insert(schema.projectTeams).values(next);
    await this.log(p.id, me.id, 'changed the executing teams');
    return { ok: true };
  }

  /** A team lead confirms the handover. There is no reject: a lead short of people raises a gap. */
  async confirm(me: MemberRow, id: string, teamId: string) {
    const { p, teams, can } = await this.load(me, id);
    if (p.stage === 'brief') throw bad('BD has not handed this project over yet');
    const t = teams.find((x) => x.id === teamId);
    if (!t) throw notFound('That team is not on this project');
    if (!can.confirmFor.includes(t.id)) throw forbidden('Only this team’s lead or the executing lead can confirm');
    if (t.status === 'confirmed') return { ok: true };
    const now = new Date().toISOString();
    await this.db.update(schema.projectTeams).set({ status: 'confirmed', confirmedBy: me.id, confirmedAt: now }).where(eq(schema.projectTeams.id, t.id));
    await this.log(p.id, me.id, `confirmed the handover for ${t.team}`);
    const left = teams.filter((x) => x.id !== t.id && x.status === 'pending').length;
    if (!left && p.stage === 'kickoff') {
      await this.db.update(schema.projects).set({ stage: 'running' }).where(eq(schema.projects.id, p.id));
      await this.log(p.id, me.id, 'completed kickoff: every team confirmed');
    }
    return { ok: true };
  }

  async addGap(me: MemberRow, id: string, raw: B) {
    const { p } = await this.load(me, id);
    const role = str(raw.role, 120).trim();
    if (!role) throw bad('Name the role that is missing');
    const gid = uid('pg-');
    await this.db.insert(schema.projectGaps).values({ id: gid, projectId: p.id, role, plan: str(raw.plan, 200).trim(), raisedBy: me.id });
    await this.log(p.id, me.id, `raised a resource gap: ${role}`);
    return { id: gid };
  }

  async updateGap(me: MemberRow, id: string, gapId: string, raw: B) {
    const { p, can } = await this.load(me, id);
    const [g] = await this.db.select().from(schema.projectGaps).where(and(eq(schema.projectGaps.id, gapId), eq(schema.projectGaps.projectId, p.id)));
    if (!g) throw notFound('That gap is not on this project');
    if (!(can.editBrief || p.execLeadId === me.id || g.raisedBy === me.id)) throw forbidden('Only the executing lead, BD or the person who raised it can change this gap');
    const set: Partial<typeof schema.projectGaps.$inferInsert> = {};
    if ('plan' in raw) set.plan = str(raw.plan, 200).trim();
    if (raw.status === 'closed' || raw.status === 'open') {
      set.status = raw.status;
      set.closedAt = raw.status === 'closed' ? new Date().toISOString() : null;
    }
    await this.db.update(schema.projectGaps).set(set).where(eq(schema.projectGaps.id, g.id));
    if (set.status && set.status !== g.status) await this.log(p.id, me.id, `${set.status === 'closed' ? 'closed' : 'reopened'} the gap: ${g.role}`);
    return { ok: true };
  }

  /** Replace the draft budget lines. Only while the budget is a draft. */
  async setLines(me: MemberRow, id: string, raw: unknown, source?: unknown) {
    const { w, p, can } = await this.load(me, id);
    if (p.budgetStatus !== 'draft') throw bad(p.budgetStatus === 'locked' ? 'The budget is locked. Changes go through an extra budget request.' : 'The budget is waiting for approval. Withdraw it to make changes.');
    if (!can.editBudget) throw forbidden('Only BD, management or the executing lead can draft the budget');
    const input = Array.isArray(raw) ? raw.slice(0, 200) : [];
    const lines: (typeof schema.budgetLines.$inferInsert)[] = [];
    for (const [i, x] of input.entries()) {
      const r = (x ?? {}) as B;
      const item = str(r.item, 160).trim();
      if (!item) continue;
      if (!BLOCKS.includes(r.block as BudgetBlock)) throw bad('Each line belongs to team deployment, variable cost, fixed cost or indirect roles');
      const qty = Number(r.qty ?? 1);
      if (!Number.isFinite(qty) || qty < 0 || qty > 10000) throw bad(`Quantity for "${item}" is not a number`);
      const unitCost = rupiah(r.unitCost, `The cost of "${item}"`);
      if (unitCost * qty > MAX_RP) throw bad(`"${item}" is too large`);
      lines.push({ id: cleanId(r.id, 'bl-'), projectId: p.id, block: r.block as BudgetBlock, team: str(r.team, 60).trim(), item, unitCost, qty, unit: str(r.unit, 40).trim(), position: i });
    }
    await this.db.delete(schema.budgetLines).where(eq(schema.budgetLines.projectId, p.id));
    if (lines.length) await this.db.insert(schema.budgetLines).values(lines);
    const office = w.admin || w.moneyList || p.bdLeadId === me.id;
    await this.db.update(schema.projects).set({ budgetSource: office ? 'cos' : 'exec' }).where(eq(schema.projects.id, p.id));
    const from = str(source, 160).trim();
    await this.log(p.id, me.id, from ? `imported the COS from ${from} (${lines.length} lines)` : `edited the draft budget (${lines.length} lines)`);
    return { ok: true };
  }

  async submitBudget(me: MemberRow, id: string, raw: B) {
    const { p, can } = await this.load(me, id);
    if (p.budgetStatus !== 'draft') throw bad('Only a draft budget can be submitted');
    if (!can.editBudget) throw forbidden('Only BD, management or the executing lead can submit the budget');
    const [line] = await this.db.select({ id: schema.budgetLines.id }).from(schema.budgetLines).where(eq(schema.budgetLines.projectId, p.id)).limit(1);
    if (!line) throw bad('Add budget lines before submitting');
    if (!p.quoteNo || p.quoteAmount <= 0) throw bad('BD has to enter the signed quotation (number and amount) before the budget can be approved');
    await this.db.update(schema.projects).set({ budgetStatus: 'submitted', budgetSubmittedBy: me.id, budgetNote: str(raw.note, 500).trim() }).where(eq(schema.projects.id, p.id));
    await this.log(p.id, me.id, 'submitted the budget for approval');
    return { ok: true };
  }

  async approveBudget(me: MemberRow, id: string) {
    const { w, p } = await this.load(me, id);
    if (!w.admin) throw forbidden('Only management (owners and admins) can approve a budget');
    if (p.budgetStatus !== 'submitted') throw bad('There is no budget waiting for approval');
    await this.db.update(schema.projects).set({ budgetStatus: 'locked', budgetApprovedBy: me.id, budgetApprovedAt: new Date().toISOString() }).where(eq(schema.projects.id, p.id));
    await this.log(p.id, me.id, 'approved and locked the budget');
    return { ok: true };
  }

  /** Back to draft: management returns it with a note, or the person who submitted withdraws it. */
  async returnBudget(me: MemberRow, id: string, raw: B) {
    const { w, p } = await this.load(me, id);
    if (p.budgetStatus !== 'submitted') throw bad('There is no budget waiting for approval');
    if (!w.admin && p.budgetSubmittedBy !== me.id) throw forbidden('Only management or the person who submitted it can send it back');
    await this.db.update(schema.projects).set({ budgetStatus: 'draft', budgetNote: str(raw.note, 500).trim() }).where(eq(schema.projects.id, p.id));
    await this.log(p.id, me.id, w.admin && p.budgetSubmittedBy !== me.id ? 'returned the budget for changes' : 'withdrew the budget');
    return { ok: true };
  }

  /** Management reopens a locked budget to change it. Logged. */
  async unlockBudget(me: MemberRow, id: string, raw: B) {
    const { w, p } = await this.load(me, id);
    if (!w.admin) throw forbidden('Only owners and admins can unlock a budget');
    if (p.budgetStatus !== 'locked') throw bad('The budget is not locked');
    const note = str(raw.note, 500).trim();
    await this.db.update(schema.projects).set({ budgetStatus: 'draft', budgetNote: note, budgetApprovedBy: null, budgetApprovedAt: null }).where(eq(schema.projects.id, p.id));
    await this.log(p.id, me.id, `unlocked the budget${note ? `: ${note}` : ''}`);
    return { ok: true };
  }

  /** Read a COS from an uploaded .xlsx or a Google Sheets link. Nothing is saved: BD checks the lines, then saves them. */
  async previewCos(me: MemberRow, id: string, input: { file?: { buffer: Buffer; originalname: string }; url?: unknown; sheet?: unknown }) {
    const { p, can } = await this.load(me, id);
    if (!can.editBudget) throw forbidden(p.budgetStatus === 'draft' ? 'Only BD, management or the executing lead can draft the budget' : 'The budget is not a draft. Unlock or withdraw it first.');
    const sheet = str(input.sheet, 120) || undefined;
    let buf: Buffer;
    let name: string;
    if (input.file) {
      buf = input.file.buffer;
      name = str(input.file.originalname, 200) || 'the uploaded file';
    } else {
      const fid = googleFileId(str(input.url, 600));
      if (!fid) throw bad('Paste the Google Sheets link (docs.google.com/spreadsheets/d/…), or upload the .xlsx file.');
      try {
        ({ buf, name } = await this.drive.readSpreadsheet(me.workspaceId, fid));
      } catch (e) {
        if (e instanceof DriveError) throw bad(e.message);
        throw e;
      }
    }
    try {
      const preview = await readCos(buf, name, sheet);
      const warnings = [...preview.warnings];
      const vat = p.vatRate ?? 11;
      if (preview.revenue && p.quoteAmount > 0) {
        const signed = Math.round(p.quoteAmount * (1 + vat / 100));
        if (Math.abs(preview.revenue - signed) > 1000 && Math.abs(preview.revenue - p.quoteAmount) > 1000)
          warnings.unshift(`This COS was made for a revenue of Rp ${preview.revenue.toLocaleString('en-US')}, but the signed quotation is Rp ${signed.toLocaleString('en-US')} with VAT. It may be for an earlier version of the quotation.`);
      }
      if (preview.quoteNo && p.quoteNo && preview.quoteNo !== p.quoteNo) warnings.unshift(`This COS is for quotation ${preview.quoteNo}; this project is ${p.quoteNo}.`);
      // The revenue is a price: only people who may see money get it.
      return { ...preview, revenue: can.seeMoney ? preview.revenue : null, warnings: can.seeMoney ? warnings : warnings.filter((x) => !x.startsWith('This COS was made for a revenue')) };
    } catch (e) {
      if (e instanceof CosError) throw bad(e.message);
      throw e;
    }
  }

  async settings(me: MemberRow) {
    const w = await this.who(me);
    if (!w.admin) throw forbidden('Only owners and admins can see who views money');
    const [st] = await this.db.select().from(schema.projectSettings).where(eq(schema.projectSettings.workspaceId, me.workspaceId));
    return { moneyViewers: st?.moneyViewers ?? [], divisions: st?.divisions ?? {} };
  }

  async setSettings(me: MemberRow, raw: B) {
    const w = await this.who(me);
    if (!w.admin) throw forbidden('Only owners and admins can change these settings');
    const [st] = await this.db.select().from(schema.projectSettings).where(eq(schema.projectSettings.workspaceId, me.workspaceId));
    let moneyViewers = st?.moneyViewers ?? [];
    let divisions = st?.divisions ?? {};
    if ('moneyViewers' in raw) {
      const ids = Array.isArray(raw.moneyViewers) ? [...new Set(raw.moneyViewers.slice(0, 100).map((x) => str(x, 64)))] : [];
      const real = ids.length ? await this.db.select({ id: schema.members.id, role: schema.members.role }).from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), inArray(schema.members.id, ids))) : [];
      if (real.some((m) => m.role === 'guest')) throw bad('Guests cannot see money. Make them a member first.');
      moneyViewers = real.map((m) => m.id);
    }
    if ('divisions' in raw) {
      const input = raw.divisions && typeof raw.divisions === 'object' ? Object.entries(raw.divisions as B).slice(0, 2000) : [];
      const ids = input.map(([k]) => str(k, 64)).filter(Boolean);
      const real = new Set(ids.length ? (await this.db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.workspaceId, me.workspaceId), inArray(schema.members.id, ids)))).map((m) => m.id) : []);
      divisions = {};
      for (const [k, v] of input) {
        const d = str(v, 60);
        if (!d || !real.has(k)) continue;
        if (!(DIVISIONS as readonly string[]).includes(d)) throw bad(`"${d}" is not a division`);
        divisions[k] = d;
      }
    }
    await this.db.insert(schema.projectSettings).values({ workspaceId: me.workspaceId, moneyViewers, divisions }).onConflictDoUpdate({ target: schema.projectSettings.workspaceId, set: { moneyViewers, divisions } });
    return { moneyViewers, divisions };
  }
}
