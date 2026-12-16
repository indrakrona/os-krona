// Domain types shared with apps/web/src/types.ts. Keep the two files identical (npm run check:types at the repo root).
export type StatusGroup = 'notstarted' | 'active' | 'done' | 'closed';

export interface Status {
  id: string;
  name: string;
  color: string;
  group: StatusGroup;
}

export type Priority = 'urgent' | 'high' | 'normal' | 'low' | null;
export type Role = 'owner' | 'admin' | 'member' | 'guest';

export interface Member {
  id: string;
  name: string;
  initials: string;
  color: string;
  role: Role;
  email?: string;
  status?: 'active' | 'invited' | 'removed';
  title?: string;
  /** When the last invitation went out; null if never invited (people added by an import). */
  invitedAt?: string | null;
  lastActiveAt?: string | null;
}

/** A named group of people (ClickUp calls these Teams). Share a space, folder or list with a team at once. */
export interface Team {
  id: string;
  name: string;
  color: string;
  memberIds: string[];
}

export interface Space {
  id: string;
  name: string;
  color: string;
  statuses: Status[];
  isPrivate?: boolean;
  /** Archived in ClickUp: hidden unless asked for. */
  archived?: boolean;
  position: number;
}

export interface Folder {
  id: string;
  spaceId: string;
  name: string;
  statuses?: Status[];
  isPrivate?: boolean;
  /** Archived in ClickUp: hidden unless asked for. */
  archived?: boolean;
  position: number;
}

export type FieldType = 'text' | 'number' | 'money' | 'dropdown' | 'date' | 'checkbox' | 'url';

export interface FieldOption {
  id: string;
  name: string;
  color: string;
}

export interface FieldDef {
  id: string;
  name: string;
  type: FieldType;
  options?: FieldOption[];
}

export interface List {
  id: string;
  spaceId: string;
  folderId: string | null;
  name: string;
  statuses?: Status[];
  fields: FieldDef[];
  isPrivate?: boolean;
  /** Archived in ClickUp: hidden unless asked for. */
  archived?: boolean;
  position: number;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Comment {
  id: string;
  authorId: string;
  body: string;
  createdAt: string;
}

export interface Activity {
  id: string;
  actorId: string;
  at: string;
  text: string;
}

export type FieldValue = string | number | boolean | null;

export interface Task {
  id: string;
  key: number;
  listId: string;
  parentId: string | null;
  name: string;
  description: string;
  statusId: string;
  assignees: string[];
  watchers: string[];
  priority: Priority;
  startDate: string | null;
  dueDate: string | null;
  tags: string[];
  fields: Record<string, FieldValue>;
  checklist: ChecklistItem[];
  comments: Comment[];
  activity: Activity[];
  attachments?: Attachment[];
  /** Ids of tasks that must finish before this one can (dependencies). */
  waitingOn?: string[];
  /** Minutes tracked on this task, by everyone. */
  timeSpent?: number;
  /** Repeat this task: a fresh copy is made for the next date. */
  repeat?: Repeat | null;
  /** Loaded in light form: description, comments and history come when the task is opened. */
  partial?: boolean;
  /** Number of comments, sent with light tasks (whose comment list is empty). */
  commentCount?: number;
  /** Archived in ClickUp: hidden from views unless closed tasks are shown. */
  archived?: boolean;
  position: number;
  createdAt: string;
  createdBy: string;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploadedBy: string;
  createdAt: string;
  /** True once the file is in the connected Google Drive. */
  inDrive: boolean;
  /** The comment it was shared in, if any. */
  commentId?: string | null;
}

export interface Notice {
  id: string;
  taskId: string;
  actorId: string;
  text: string;
  at: string;
  read: boolean;
}

export type ViewKind = 'list' | 'board' | 'calendar' | 'gantt';
export type GroupBy = 'status' | 'assignee' | 'priority' | 'none';

export type Route =
  | { kind: 'home' }
  | { kind: 'mytasks' }
  | { kind: 'company' }
  | { kind: 'settings' }
  | { kind: 'inbox' }
  | { kind: 'everything' }
  | { kind: 'people' }
  | { kind: 'import' }
  | { kind: 'drive' }
  | { kind: 'projects' }
  | { kind: 'project'; id: string }
  | { kind: 'space'; id: string }
  | { kind: 'folder'; id: string }
  | { kind: 'list'; id: string };

export interface Filters {
  assignees: string[];
  priorities: Exclude<Priority, null>[];
  statusGroups: StatusGroup[];
  text: string;
}

export type Level = 'view' | 'comment' | 'edit' | 'full';

export interface Grant {
  locationType: 'space' | 'folder' | 'list';
  locationId: string;
  /** A person's id, or a team's id when principal is 'team'. */
  memberId: string;
  principal?: 'member' | 'team';
  level: GrantLevel;
}

/** 'none' shuts someone out of a place they would otherwise see. */
export type GrantLevel = 'none' | Level;
/**
 * Where members start: 'closed' = only what they are given (like guests);
 * 'open-edit' / 'open-full' = every place that is not private, at Edit or Full.
 */
export type MemberAccess = 'closed' | 'open-edit' | 'open-full';

export interface AccessEvent {
  id: string;
  actorId: string;
  locationType: 'space' | 'folder' | 'list';
  locationId: string;
  principal: 'member' | 'team';
  memberId: string;
  from: GrantLevel | null;
  to: GrantLevel | null;
  at: string;
}

export type RepeatEvery = 'day' | 'week' | '2weeks' | 'month' | 'year';
/**
 * done: the next copy is made when this one is marked done or closed.
 * schedule: the next copy is made on the due date, done or not (or straight away if it is finished early).
 */
export interface Repeat {
  every: RepeatEvery;
  on: 'done' | 'schedule';
}

/** Personal settings that follow a person across devices. */
export interface Prefs {
  /** 'space:<id>', 'folder:<id>' or 'list:<id>', in the order shown. */
  favorites: string[];
  /** Space ids in the order this person put them in the sidebar. */
  spaceOrder: string[];
  /** Task ids pinned to the tray at the bottom of the screen. */
  tray: string[];
}

/* ---------- Client projects: handover from BD, kickoff, budget ---------- */

/** Krona's divisions. Each person belongs to one; the people pickers in client projects follow them. */
export const DIVISIONS = ['Management', 'Business Development', 'Project Management', 'Account Management', 'Strategic', 'Creative', 'Social Media', 'Advertising', 'KOL', 'SEO', 'IT', 'Finance', 'HR', 'Legal', 'Freelancer', 'Vendor'] as const;
export type Division = (typeof DIVISIONS)[number];

export type ProjectKind = 'retainer' | 'oneoff';
export type ProjectStage = 'brief' | 'kickoff' | 'running' | 'closed';
export type BudgetStatus = 'draft' | 'submitted' | 'locked';
export type BudgetBlock = 'team' | 'variable' | 'fixed' | 'indirect';

export interface BriefDeliverable {
  id: string;
  item: string;
  /** Free text so "Up to 2" or "1 each" fit. */
  perMonth: string;
  total: string;
}
export interface BriefKpi {
  id: string;
  metric: string;
  now: string;
  target: string;
}
export interface BriefRole {
  id: string;
  role: string;
  person: string;
}
export interface BriefCheck {
  id: string;
  item: string;
  done: boolean;
}
export interface BriefLink {
  id: string;
  label: string;
  url: string;
}
export interface Brief {
  scope: string;
  deliverables: BriefDeliverable[];
  kpis: BriefKpi[];
  roles: BriefRole[];
  checklist: BriefCheck[];
  links: BriefLink[];
}

/** One executing team's confirmation at kickoff. Teams cannot reject; they raise gaps. */
export interface KickoffTeam {
  id: string;
  team: string;
  leadId: string | null;
  status: 'pending' | 'confirmed' | 'na';
  confirmedBy: string | null;
  confirmedAt: string | null;
}

export interface ResourceGap {
  id: string;
  role: string;
  plan: string;
  status: 'open' | 'closed';
  raisedBy: string;
  createdAt: string;
  closedAt: string | null;
}

export interface BudgetLine {
  id: string;
  block: BudgetBlock;
  team: string;
  item: string;
  /** Rupiah, whole numbers. */
  unitCost: number;
  qty: number;
  unit: string;
  planned: number;
  /** Work orders issued. Always 0 until work orders arrive. */
  committed: number;
  actual: number;
  remaining: number;
}

export interface ProjectSummary {
  id: string;
  client: string;
  name: string;
  kind: ProjectKind;
  stage: ProjectStage;
  startMonth: string;
  months: number;
  kickoffDate: string | null;
  budgetStatus: BudgetStatus;
  openGaps: number;
  confirmed: number;
  teams: number;
}

export interface Project extends ProjectSummary {
  bdLeadId: string | null;
  execLeadId: string | null;
  spaceId: string | null;
  brief: Brief;
  kickoff: KickoffTeam[];
  gaps: ResourceGap[];
  lines: BudgetLine[];
  budgetSource: 'cos' | 'exec';
  budgetNote: string;
  budgetSubmittedBy: string | null;
  budgetApprovedBy: string | null;
  budgetApprovedAt: string | null;
  /** Only for people who may see money (owners, admins, people on the money list). */
  quote?: { number: string; version: string; date: string; amount: number; vatRate: number };
  /** What this person may do here. */
  can: { editBrief: boolean; seeMoney: boolean; editBudget: boolean; approveBudget: boolean; admin: boolean; confirmFor: string[] };
  events: { id: string; actorId: string; action: string; at: string }[];
}

/** A COS read from a spreadsheet, before anyone saves it as the draft budget. */
export interface CosPreview {
  fileName: string;
  sheets: string[];
  sheet: string;
  quoteNo: string;
  brand: string;
  /** The revenue the COS was made for (with VAT). Only for people who may see money. */
  revenue: number | null;
  lines: { block: BudgetBlock; team: string; item: string; unitCost: number; qty: number; unit: string; planned: number }[];
  totals: Record<BudgetBlock, number>;
  warnings: string[];
}
