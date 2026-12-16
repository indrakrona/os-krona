import { sql } from 'drizzle-orm';
import { pgTable, text, integer, bigint, boolean, jsonb, doublePrecision, timestamp, index, uniqueIndex, primaryKey } from 'drizzle-orm/pg-core';
import type { ChecklistItem, FieldDef, FieldValue, Status, Repeat, Brief } from '../domain/types';

const ts = (n: string) => timestamp(n, { withTimezone: true, mode: 'string' });

export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nextKey: integer('next_key').notNull().default(1001),
  lastDigestOn: text('last_digest_on'),
  /** Where members start: closed, open-edit or open-full (see MemberAccess). */
  memberAccess: text('member_access').notNull().default('open-full').$type<'closed' | 'open-edit' | 'open-full'>(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const members = pgTable(
  'members',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    initials: text('initials').notNull(),
    color: text('color').notNull(),
    role: text('role').notNull().$type<'owner' | 'admin' | 'member' | 'guest'>(),
    status: text('status').notNull().default('active').$type<'active' | 'invited' | 'removed'>(),
    passwordHash: text('password_hash'),
    notifyEmail: boolean('notify_email').notNull().default(true),
    notifyDigest: boolean('notify_digest').notNull().default(true),
    externalId: text('external_id'),
    title: text('title').notNull().default(''),
    /** When the last invitation was sent. Null for people added by an import who were never invited. */
    invitedAt: ts('invited_at'),
    lastActiveAt: ts('last_active_at'),
    /** Personal settings: favourites ('space:id' / 'folder:id' / 'list:id'), sidebar space order, tray task ids. */
    prefs: jsonb('prefs').notNull().$type<{ favorites?: string[]; spaceOrder?: string[]; tray?: string[] }>().default({}),
    /** Set when this record was merged into another person; the record stays for history. */
    mergedInto: text('merged_into'),
    /** Set when an admin chose the password: the person picks their own at first sign-in. */
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => ({ email: uniqueIndex('members_ws_email').on(t.workspaceId, t.email) }),
);

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  memberId: text('member_id').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const invitations = pgTable('invitations', {
  tokenHash: text('token_hash').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  memberId: text('member_id').notNull(),
  invitedBy: text('invited_by').notNull(),
  expiresAt: ts('expires_at').notNull(),
  acceptedAt: ts('accepted_at'),
});

export const spaces = pgTable('spaces', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  statuses: jsonb('statuses').notNull().$type<Status[]>(),
  isPrivate: boolean('is_private').notNull().default(false),
  position: doublePrecision('position').notNull().default(0),
  externalId: text('external_id'),
  /** Archived in ClickUp: kept, hidden unless asked for. */
  archived: boolean('archived').notNull().default(false),
}, (t) => ({ external: uniqueIndex('spaces_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`) }));

export const folders = pgTable('folders', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  spaceId: text('space_id').notNull(),
  name: text('name').notNull(),
  statuses: jsonb('statuses').$type<Status[] | null>(),
  isPrivate: boolean('is_private').notNull().default(false),
  position: doublePrecision('position').notNull().default(0),
  externalId: text('external_id'),
  archived: boolean('archived').notNull().default(false),
}, (t) => ({ external: uniqueIndex('folders_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`) }));

export const lists = pgTable(
  'lists',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    spaceId: text('space_id').notNull(),
    folderId: text('folder_id'),
    name: text('name').notNull(),
    statuses: jsonb('statuses').$type<Status[] | null>(),
    fields: jsonb('fields').notNull().$type<FieldDef[]>().default([]),
    isPrivate: boolean('is_private').notNull().default(false),
    position: doublePrecision('position').notNull().default(0),
    externalId: text('external_id'),
    archived: boolean('archived').notNull().default(false),
  },
  (t) => ({ space: index('lists_space').on(t.spaceId), external: uniqueIndex('lists_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`) }),
);

export const grants = pgTable('grants', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  locationType: text('location_type').notNull().$type<'space' | 'folder' | 'list'>(),
  locationId: text('location_id').notNull(),
  /** A person's id, or a team's id when principal is 'team'. */
  memberId: text('member_id').notNull(),
  principal: text('principal').notNull().default('member').$type<'member' | 'team'>(),
  level: text('level').notNull().$type<'none' | 'view' | 'comment' | 'edit' | 'full'>(),
});

/** Every change to who can open what. */
export const accessEvents = pgTable(
  'access_events',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    actorId: text('actor_id').notNull(),
    locationType: text('location_type').notNull().$type<'space' | 'folder' | 'list'>(),
    locationId: text('location_id').notNull(),
    principal: text('principal').notNull().$type<'member' | 'team'>(),
    memberId: text('member_id').notNull(),
    fromLevel: text('from_level').$type<'none' | 'view' | 'comment' | 'edit' | 'full'>(),
    toLevel: text('to_level').$type<'none' | 'view' | 'comment' | 'edit' | 'full'>(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => ({ byWs: index('access_events_ws_at').on(t.workspaceId, t.at) }),
);

export const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: text('team_id').notNull(),
    memberId: text('member_id').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.teamId, t.memberId] }) }),
);

export const passwordResets = pgTable('password_resets', {
  tokenHash: text('token_hash').primaryKey(),
  memberId: text('member_id').notNull(),
  createdBy: text('created_by').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
});

/** Who changed what about a person: invitations, roles, resets, merges. */
export const memberEvents = pgTable(
  'member_events',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    memberId: text('member_id').notNull(),
    actorId: text('actor_id').notNull(),
    text: text('text').notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => ({ member: index('member_events_member').on(t.memberId) }),
);

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    key: integer('key').notNull(),
    listId: text('list_id').notNull(),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    statusId: text('status_id').notNull(),
    assignees: jsonb('assignees').notNull().$type<string[]>().default([]),
    watchers: jsonb('watchers').notNull().$type<string[]>().default([]),
    priority: text('priority').$type<'urgent' | 'high' | 'normal' | 'low' | null>(),
    startDate: text('start_date'),
    dueDate: text('due_date'),
    tags: jsonb('tags').notNull().$type<string[]>().default([]),
    fields: jsonb('fields').notNull().$type<Record<string, FieldValue>>().default({}),
    checklist: jsonb('checklist').notNull().$type<ChecklistItem[]>().default([]),
    /** Tasks that must finish before this one (Gantt dependencies). */
    waitingOn: jsonb('waiting_on').notNull().$type<string[]>().default([]),
    /** Repeat settings; moves to the next copy when that copy is made. */
    repeat: jsonb('repeat').$type<Repeat | null>(),
    // Delivery history, kept up to date as the task moves (feeds the dashboards).
    /** First time the task entered an active status. */
    startedAt: ts('started_at'),
    /** When it last entered a done or closed status; cleared when reopened. */
    closedAt: ts('closed_at'),
    statusChangedAt: ts('status_changed_at'),
    reopenCount: integer('reopen_count').notNull().default(0),
    /** Times it went from a review status back to work. */
    revisionCount: integer('revision_count').notNull().default(0),
    /** Times the due date was pushed later, and by how many days in total. */
    slipCount: integer('slip_count').notNull().default(0),
    slipDays: integer('slip_days').notNull().default(0),
    position: doublePrecision('position').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdBy: text('created_by').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
    externalId: text('external_id'),
    /** Archived in ClickUp: kept, hidden from views and the start-up load. */
    archived: boolean('archived').notNull().default(false),
    /** ClickUp's own last-updated stamp, so a full sync re-reads comments only for tasks that changed. */
    externalUpdatedAt: text('external_updated_at'),
    /** Last time anything about the task changed (its row, comments, files, time). Clients fetch changes since then. */
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  (t) => ({
    list: index('tasks_list').on(t.listId),
    parent: index('tasks_parent').on(t.parentId),
    changed: index('tasks_ws_changed').on(t.workspaceId, t.changedAt),
    // One K-OS task per ClickUp task, ever: imports and syncs can never make a duplicate.
    external: uniqueIndex('tasks_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`),
  }),
);

export const comments = pgTable(
  'comments',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    taskId: text('task_id').notNull(),
    authorId: text('author_id').notNull(),
    body: text('body').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    externalId: text('external_id'),
  },
  (t) => ({ task: index('comments_task').on(t.taskId), external: uniqueIndex('comments_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`) }),
);

export const activity = pgTable(
  'activity',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    taskId: text('task_id').notNull(),
    actorId: text('actor_id').notNull(),
    text: text('text').notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => ({ task: index('activity_task').on(t.taskId) }),
);

export const notices = pgTable(
  'notices',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    memberId: text('member_id').notNull(),
    taskId: text('task_id').notNull(),
    actorId: text('actor_id').notNull(),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    at: ts('at').notNull().defaultNow(),
    read: boolean('read').notNull().default(false),
  },
  (t) => ({ member: index('notices_member').on(t.memberId) }),
);

export const importJobs = pgTable('import_jobs', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  status: text('status').notNull().$type<'running' | 'done' | 'failed' | 'interrupted'>(),
  /** import = first import from the wizard, sync = changes since the last sync, full = everything again. */
  kind: text('kind').notNull().default('import').$type<'import' | 'sync' | 'full' | 'audit' | 'docs'>(),
  /** Who or what started it: a person's id, or 'auto'. */
  startedBy: text('started_by'),
  progress: jsonb('progress').notNull().$type<{ listsDone: number; listsTotal: number; tasks: number; step: string }>().default({ listsDone: 0, listsTotal: 0, tasks: 0, step: '' }),
  heartbeatAt: ts('heartbeat_at'),
  counts: jsonb('counts').notNull().$type<Record<string, number>>().default({}),
  log: jsonb('log').notNull().$type<string[]>().default([]),
  error: text('error'),
  /** For audits: how K-OS compares with ClickUp. */
  report: jsonb('report').$type<Record<string, unknown>>(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
});

/** The saved ClickUp connection, so the team can press Sync (or let it run on a schedule). */
export const clickupSync = pgTable('clickup_sync', {
  workspaceId: text('workspace_id').primaryKey(),
  /** The personal API token, sealed with SECRET_KEY. */
  tokenSealed: text('token_sealed').notNull(),
  teamId: text('team_id').notNull(),
  teamName: text('team_name').notNull().default(''),
  spaceIds: jsonb('space_ids').notNull().$type<string[]>().default([]),
  spaceNames: jsonb('space_names').notNull().$type<string[]>().default([]),
  includeClosed: boolean('include_closed').notNull().default(true),
  includeComments: boolean('include_comments').notNull().default(true),
  /** Mirror every ClickUp space, including ones added later (instead of only spaceIds). */
  allSpaces: boolean('all_spaces').notNull().default(true),
  auto: text('auto').notNull().default('off').$type<'off' | 'hourly' | '3h' | 'daily'>(),
  savedBy: text('saved_by').notNull(),
  /** When the last successful sync started: the next sync asks ClickUp for changes after this. */
  lastSyncedAt: ts('last_synced_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Time spent on tasks: a running timer (endedAt null) or a finished entry. */
export const timeEntries = pgTable(
  'time_entries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    taskId: text('task_id').notNull(),
    memberId: text('member_id').notNull(),
    startedAt: ts('started_at').notNull(),
    endedAt: ts('ended_at'),
    minutes: integer('minutes').notNull().default(0),
    note: text('note').notNull().default(''),
    externalId: text('external_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => ({ task: index('time_entries_task').on(t.taskId), member: index('time_entries_member').on(t.memberId, t.startedAt), external: uniqueIndex('time_entries_ws_external').on(t.workspaceId, t.externalId).where(sql`external_id is not null`) }),
);

/** Files attached to tasks. Kept on the server until Google Drive has them (when Drive is connected). */
export const attachments = pgTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    taskId: text('task_id').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    uploadedBy: text('uploaded_by').notNull(),
    /** Path under UPLOAD_DIR while the file is kept on the server; null once only Drive has it. */
    localPath: text('local_path'),
    /** Set when the file was shared in a comment. */
    commentId: text('comment_id'),
    /** Uploaded while writing a comment that has not been sent yet. Hidden everywhere until sent. */
    draft: boolean('draft').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => ({ task: index('attachments_task').on(t.taskId) }),
);

/** The Google account whose Drive mirrors this workspace. */
export const driveAccounts = pgTable('drive_accounts', {
  workspaceId: text('workspace_id').primaryKey(),
  email: text('email').notNull(),
  /** Encrypted with SECRET_KEY. */
  refreshToken: text('refresh_token').notNull(),
  rootFolderId: text('root_folder_id').notNull(),
  connectedBy: text('connected_by').notNull(),
  connectedAt: ts('connected_at').notNull().defaultNow(),
  lastSyncAt: ts('last_sync_at'),
  lastError: text('last_error'),
});

/** Which Drive folder or file stands for which space, folder, list or attachment. */
export const driveLinks = pgTable(
  'drive_links',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    entityType: text('entity_type').notNull().$type<'space' | 'folder' | 'list' | 'file'>(),
    entityId: text('entity_id').notNull(),
    driveId: text('drive_id').notNull(),
    /** The name and parent Drive last got from K-OS, to spot renames and moves. */
    name: text('name').notNull(),
    parentDriveId: text('parent_drive_id').notNull(),
    deletedAt: ts('deleted_at'),
  },
  (t) => ({ entity: uniqueIndex('drive_links_entity').on(t.workspaceId, t.entityType, t.entityId) }),
);

/** The Google Cloud OAuth client K-OS signs in with, entered by an owner on the Google Drive page. */
export const googleApps = pgTable('google_apps', {
  workspaceId: text('workspace_id').primaryKey(),
  clientId: text('client_id').notNull(),
  /** Encrypted with SECRET_KEY. */
  clientSecret: text('client_secret').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Apps (Claude) that registered themselves to sign people in to K-OS (OAuth dynamic client registration). */
export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  name: text('name').notNull().default(''),
  redirectUris: jsonb('redirect_uris').notNull().$type<string[]>().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** One-time codes handed back after a person approves an app (valid a few minutes). */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull(),
  memberId: text('member_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  expiresAt: ts('expires_at').notNull(),
});

/** Access granted to an app, acting as one person. Tokens are stored hashed. */
export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').notNull(),
    memberId: text('member_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    accessHash: text('access_hash').notNull(),
    refreshHash: text('refresh_hash').notNull(),
    accessExpiresAt: ts('access_expires_at').notNull(),
    refreshExpiresAt: ts('refresh_expires_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => ({ byAccess: index('oauth_tokens_access').on(t.accessHash), byRefresh: index('oauth_tokens_refresh').on(t.refreshHash), byMember: index('oauth_tokens_member').on(t.memberId) }),
);

/** Bulk clean-ups (closing old open tasks), kept so they can be undone. */
export const bulkChanges = pgTable('bulk_changes', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  actorId: text('actor_id').notNull(),
  label: text('label').notNull(),
  /** What each task was before: restored on undo. */
  changes: jsonb('changes').notNull().$type<{ taskId: string; statusId: string; closedAt: string | null; statusChangedAt: string | null; to: string }[]>(),
  at: ts('at').notNull().defaultNow(),
  undoneAt: ts('undone_at'),
});

/** ClickUp Docs copied into Google Drive as Google Docs. */
export const clickupDocs = pgTable(
  'clickup_docs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    /** The ClickUp doc id. */
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    driveId: text('drive_id'),
    /** Where it sits in ClickUp, e.g. "CLIENTS / Hanwa". */
    location: text('location').notNull().default(''),
    /** A fingerprint of what was copied, to skip unchanged docs. */
    contentHash: text('content_hash'),
    archived: boolean('archived').notNull().default(false),
    syncedAt: ts('synced_at'),
  },
  (t) => ({ external: uniqueIndex('clickup_docs_ws_external').on(t.workspaceId, t.externalId) }),
);

/** Personal API keys: a program acts as this person, with this person's access. Only a hash is kept. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    memberId: text('member_id').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** The first characters of the key, shown so people can tell keys apart. */
    prefix: text('prefix').notNull(),
    scope: text('scope').notNull().default('read').$type<'read' | 'write'>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => ({ hash: uniqueIndex('api_keys_hash').on(t.tokenHash) }),
);

/** Webhooks: K-OS posts events to another platform. Sent as the person who made it, so only what they can see. */
export const webhooks = pgTable('webhooks', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  createdBy: text('created_by').notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** Sealed; used to sign every delivery. */
  secretSealed: text('secret_sealed').notNull(),
  events: jsonb('events').notNull().$type<string[]>().default([]),
  /** Only events from this space, folder or list (all when empty). */
  locationType: text('location_type').$type<'space' | 'folder' | 'list'>(),
  locationId: text('location_id'),
  active: boolean('active').notNull().default(true),
  failures: integer('failures').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastDeliveryAt: ts('last_delivery_at'),
  disabledReason: text('disabled_reason'),
});

/** Each event sent to a webhook, with its result, kept two weeks for the delivery log and retries. */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: text('id').primaryKey(),
  webhookId: text('webhook_id').notNull(),
  event: text('event').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull().default('pending').$type<'pending' | 'done' | 'failed'>(),
  attempts: integer('attempts').notNull().default(0),
  responseCode: integer('response_code'),
  error: text('error'),
  nextAttemptAt: ts('next_attempt_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  deliveredAt: ts('delivered_at'),
});

/* ---------- Client projects: handover from BD, kickoff, budget ---------- */

/** Who may see quotation prices and margins, besides owners and admins (Finance, BD leads). */
export const projectSettings = pgTable('project_settings', {
  workspaceId: text('workspace_id').primaryKey(),
  moneyViewers: jsonb('money_viewers').notNull().$type<string[]>().default([]),
  /** memberId → division, e.g. "Business Development". */
  divisions: jsonb('divisions').notNull().$type<Record<string, string>>().default({}),
});

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    client: text('client').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().$type<'retainer' | 'oneoff'>(),
    stage: text('stage').notNull().default('brief').$type<'brief' | 'kickoff' | 'running' | 'closed'>(),
    /** First month, YYYY-MM. */
    startMonth: text('start_month').notNull(),
    months: integer('months').notNull().default(1),
    kickoffDate: text('kickoff_date'),
    bdLeadId: text('bd_lead_id'),
    execLeadId: text('exec_lead_id'),
    spaceId: text('space_id'),
    quoteNo: text('quote_no').notNull().default(''),
    quoteVersion: text('quote_version').notNull().default(''),
    quoteDate: text('quote_date').notNull().default(''),
    /** Rupiah before VAT. */
    quoteAmount: bigint('quote_amount', { mode: 'number' }).notNull().default(0),
    vatRate: doublePrecision('vat_rate').notNull().default(11),
    brief: jsonb('brief').notNull().$type<Brief>(),
    budgetStatus: text('budget_status').notNull().default('draft').$type<'draft' | 'submitted' | 'locked'>(),
    budgetSource: text('budget_source').notNull().default('cos').$type<'cos' | 'exec'>(),
    budgetNote: text('budget_note').notNull().default(''),
    budgetSubmittedBy: text('budget_submitted_by'),
    budgetApprovedBy: text('budget_approved_by'),
    budgetApprovedAt: ts('budget_approved_at'),
    createdBy: text('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => ({ ws: index('projects_ws').on(t.workspaceId), quote: uniqueIndex('projects_ws_quote').on(t.workspaceId, t.quoteNo, t.quoteVersion).where(sql`quote_no <> ''`) }),
);

export const projectTeams = pgTable(
  'project_teams',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    team: text('team').notNull(),
    leadId: text('lead_id'),
    status: text('status').notNull().default('pending').$type<'pending' | 'confirmed' | 'na'>(),
    confirmedBy: text('confirmed_by'),
    confirmedAt: ts('confirmed_at'),
    position: integer('position').notNull().default(0),
  },
  (t) => ({ project: index('project_teams_project').on(t.projectId) }),
);

export const projectGaps = pgTable(
  'project_gaps',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    role: text('role').notNull(),
    plan: text('plan').notNull().default(''),
    status: text('status').notNull().default('open').$type<'open' | 'closed'>(),
    raisedBy: text('raised_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
  },
  (t) => ({ project: index('project_gaps_project').on(t.projectId) }),
);

export const budgetLines = pgTable(
  'budget_lines',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    block: text('block').notNull().$type<'team' | 'variable' | 'fixed' | 'indirect'>(),
    team: text('team').notNull().default(''),
    item: text('item').notNull(),
    unitCost: bigint('unit_cost', { mode: 'number' }).notNull().default(0),
    qty: doublePrecision('qty').notNull().default(1),
    unit: text('unit').notNull().default(''),
    position: integer('position').notNull().default(0),
  },
  (t) => ({ project: index('budget_lines_project').on(t.projectId) }),
);

/** Every change to a project, its kickoff and its budget: who did what, when. */
export const projectEvents = pgTable(
  'project_events',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => ({ project: index('project_events_project_at').on(t.projectId, t.at) }),
);
