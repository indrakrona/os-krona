import type { Folder, List, Member, Notice, Space, Status, Task, Priority, FieldValue } from '../types';
import { addDays, today, uid } from '../lib/util';

export const ME = 'm-indra';

export const STATUS_COLORS = ['#8a8d90', '#3b6fd8', '#d8912b', '#7b5cd6', '#1f9aa3', '#2f9e6b', '#4b4e55', '#c93c3d'];

export function defaultStatuses(): Status[] {
  return [
    { id: uid('st-'), name: 'To do', color: '#8a8d90', group: 'notstarted' },
    { id: uid('st-'), name: 'In progress', color: '#3b6fd8', group: 'active' },
    { id: uid('st-'), name: 'Review', color: '#d8912b', group: 'active' },
    { id: uid('st-'), name: 'Done', color: '#2f9e6b', group: 'done' },
    { id: uid('st-'), name: 'Closed', color: '#4b4e55', group: 'closed' },
  ];
}

export interface SeedState {
  members: Member[];
  spaces: Space[];
  folders: Folder[];
  lists: List[];
  tasks: Task[];
  notices: Notice[];
  nextKey: number;
}

export function buildSeed(): SeedState {
  const T = today();
  const d = (n: number) => addDays(T, n);
  const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600e3).toISOString();

  const members: Member[] = [
    { id: ME, name: 'Indra', initials: 'IN', color: '#EC5051', role: 'owner' },
    { id: 'm-sekar', name: 'Sekar Ayu', initials: 'SA', color: '#3b6fd8', role: 'admin' },
    { id: 'm-dimas', name: 'Dimas Pratama', initials: 'DP', color: '#1f9aa3', role: 'member' },
    { id: 'm-nadia', name: 'Nadia Putri', initials: 'NP', color: '#7b5cd6', role: 'member' },
    { id: 'm-fajar', name: 'Fajar Hidayat', initials: 'FH', color: '#d8912b', role: 'member' },
    { id: 'm-laras', name: 'Laras Wulandari', initials: 'LW', color: '#2f9e6b', role: 'member' },
    { id: 'm-yoga', name: 'Yoga Saputra', initials: 'YS', color: '#4b4e55', role: 'member' },
    { id: 'm-amel', name: 'Amelia (client)', initials: 'AM', color: '#8a8d90', role: 'guest' },
  ];

  const spClients: Space = { id: 'sp-clients', name: 'Clients', color: '#EC5051', statuses: defaultStatuses(), position: 1 };
  const spHQ: Space = { id: 'sp-hq', name: 'HQ', color: '#16171D', statuses: defaultStatuses(), position: 2 };
  const designStatuses: Status[] = [
    { id: uid('st-'), name: 'Brief', color: '#8a8d90', group: 'notstarted' },
    { id: uid('st-'), name: 'Designing', color: '#3b6fd8', group: 'active' },
    { id: uid('st-'), name: 'Internal review', color: '#7b5cd6', group: 'active' },
    { id: uid('st-'), name: 'Client review', color: '#d8912b', group: 'active' },
    { id: uid('st-'), name: 'Approved', color: '#2f9e6b', group: 'done' },
    { id: uid('st-'), name: 'Closed', color: '#4b4e55', group: 'closed' },
  ];
  const spDesign: Space = { id: 'sp-design', name: 'Creative / Design', color: '#7b5cd6', statuses: designStatuses, position: 3 };
  const spBiz: Space = { id: 'sp-biz', name: 'Business', color: '#1f9aa3', statuses: defaultStatuses(), position: 4 };
  const spCEO: Space = { id: 'sp-ceo', name: 'CEO Space', color: '#d8912b', statuses: defaultStatuses(), isPrivate: true, position: 5 };
  const spaces = [spClients, spHQ, spDesign, spBiz, spCEO];

  const folders: Folder[] = [
    { id: 'f-plus500', spaceId: spClients.id, name: 'Plus 500', position: 1 },
    { id: 'f-viro', spaceId: spClients.id, name: 'Viro', position: 2 },
    { id: 'f-idx', spaceId: spClients.id, name: 'IDX', position: 3 },
    { id: 'f-pgn', spaceId: spClients.id, name: 'PGN LNG', position: 4 },
    { id: 'f-proposal', spaceId: spBiz.id, name: 'Proposal', position: 1 },
  ];

  const pipelineStatuses: Status[] = [
    { id: uid('st-'), name: 'Lead', color: '#8a8d90', group: 'notstarted' },
    { id: uid('st-'), name: 'Proposal sent', color: '#3b6fd8', group: 'active' },
    { id: uid('st-'), name: 'Negotiation', color: '#d8912b', group: 'active' },
    { id: uid('st-'), name: 'Won', color: '#2f9e6b', group: 'done' },
    { id: uid('st-'), name: 'Lost', color: '#4b4e55', group: 'closed' },
  ];

  const channel = {
    id: 'fd-channel',
    name: 'Channel',
    type: 'dropdown' as const,
    options: [
      { id: 'o-ig', name: 'Instagram', color: '#7b5cd6' },
      { id: 'o-tt', name: 'TikTok', color: '#16171D' },
      { id: 'o-li', name: 'LinkedIn', color: '#3b6fd8' },
      { id: 'o-yt', name: 'YouTube', color: '#c93c3d' },
    ],
  };
  const format = {
    id: 'fd-format',
    name: 'Format',
    type: 'dropdown' as const,
    options: [
      { id: 'o-reel', name: 'Reels', color: '#d8912b' },
      { id: 'o-carousel', name: 'Carousel', color: '#1f9aa3' },
      { id: 'o-static', name: 'Static', color: '#8a8d90' },
      { id: 'o-article', name: 'Article', color: '#2f9e6b' },
    ],
  };
  const value = { id: 'fd-value', name: 'Deal value', type: 'money' as const };
  const ext = { id: 'fd-link', name: 'Brief link', type: 'url' as const };

  const lists: List[] = [
    { id: 'l-p5-cal', spaceId: spClients.id, folderId: 'f-plus500', name: 'Content Calendar', fields: [channel, format], position: 1 },
    { id: 'l-p5-todo', spaceId: spClients.id, folderId: 'f-plus500', name: 'To-Dos', fields: [], position: 2 },
    { id: 'l-p5-mom', spaceId: spClients.id, folderId: 'f-plus500', name: 'MoM', fields: [], position: 3 },
    { id: 'l-viro-brand', spaceId: spClients.id, folderId: 'f-viro', name: 'Master Brand', fields: [], position: 1 },
    { id: 'l-viro-todo', spaceId: spClients.id, folderId: 'f-viro', name: 'To-Dos', fields: [], position: 2 },
    { id: 'l-idx-cal', spaceId: spClients.id, folderId: 'f-idx', name: 'Content Calendar', fields: [channel, format], position: 1 },
    { id: 'l-idx-todo', spaceId: spClients.id, folderId: 'f-idx', name: 'To-Dos', fields: [], position: 2 },
    { id: 'l-pgn-todo', spaceId: spClients.id, folderId: 'f-pgn', name: 'To-Dos', fields: [], position: 1 },
    { id: 'l-pgn-rep', spaceId: spClients.id, folderId: 'f-pgn', name: 'Reports', fields: [], position: 2 },
    { id: 'l-hq-events', spaceId: spHQ.id, folderId: null, name: 'Company Events', fields: [], position: 1 },
    { id: 'l-hq-ops', spaceId: spHQ.id, folderId: null, name: 'Operations', fields: [], position: 2 },
    { id: 'l-design-req', spaceId: spDesign.id, folderId: null, name: 'Design Requests', fields: [ext], position: 1 },
    { id: 'l-biz-pipe', spaceId: spBiz.id, folderId: 'f-proposal', name: 'Pipeline 2027', statuses: pipelineStatuses, fields: [value], position: 1 },
    { id: 'l-biz-inv', spaceId: spBiz.id, folderId: null, name: 'Invoicing', fields: [], position: 2 },
    { id: 'l-ceo-notes', spaceId: spCEO.id, folderId: null, name: 'Notes', fields: [], position: 1 },
  ];

  const statusesFor = (listId: string): Status[] => {
    const l = lists.find((x) => x.id === listId)!;
    if (l.statuses) return l.statuses;
    const f = folders.find((x) => x.id === l.folderId);
    if (f?.statuses) return f.statuses;
    return spaces.find((s) => s.id === l.spaceId)!.statuses;
  };

  let key = 1001;
  const tasks: Task[] = [];
  type Seed = {
    name: string;
    st: number; // index into the list's statuses
    who?: string[];
    due?: number | null;
    start?: number | null;
    pri?: Priority;
    tags?: string[];
    desc?: string;
    fields?: Record<string, FieldValue>;
    check?: [string, boolean][];
    subs?: Omit<Seed, 'subs'>[];
    comments?: [string, string, number][];
  };

  const add = (listId: string, s: Seed, parentId: string | null = null, pos = 0): Task => {
    const sts = statusesFor(listId);
    const t: Task = {
      id: uid('t-'),
      key: key++,
      listId,
      parentId,
      name: s.name,
      description: s.desc ?? '',
      statusId: sts[Math.min(s.st, sts.length - 1)].id,
      assignees: s.who ?? [],
      watchers: Array.from(new Set([ME, ...(s.who ?? [])])),
      priority: s.pri ?? null,
      startDate: s.start == null ? null : d(s.start),
      dueDate: s.due == null ? null : d(s.due),
      tags: s.tags ?? [],
      fields: s.fields ?? {},
      checklist: (s.check ?? []).map(([text, done]) => ({ id: uid('c-'), text, done })),
      comments: (s.comments ?? []).map(([authorId, body, h]) => ({ id: uid('cm-'), authorId, body, createdAt: iso(h) })),
      activity: [{ id: uid('a-'), actorId: s.who?.[0] ?? ME, at: iso(72 + pos), text: 'created this task' }],
      position: pos * 1024 + 1024,
      createdAt: iso(72 + pos),
      createdBy: ME,
    };
    tasks.push(t);
    (s.subs ?? []).forEach((sub, i) => add(listId, sub, t.id, i));
    return t;
  };
  const many = (listId: string, items: Seed[]) => items.forEach((s, i) => add(listId, s, null, i));

  many('l-p5-cal', [
    { name: 'Reels: 3 signs of a volatile market', st: 1, who: ['m-nadia'], due: 1, pri: 'high', fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-reel' }, tags: ['Q1 always-on'],
      desc: 'Hook in the first 2 seconds. Script approved by compliance last week; use the new risk disclaimer end card.',
      check: [['Script', true], ['Voice-over', true], ['Edit first cut', false], ['Compliance check', false]],
      comments: [['m-sekar', 'Client asked to swap the second sign for "spreads widening". @Nadia can you update the script?', 20], ['m-nadia', 'Updated, new VO recorded this morning.', 6]] },
    { name: 'Carousel: CFD basics in 5 slides', st: 2, who: ['m-dimas', 'm-nadia'], due: 0, pri: 'normal', fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-carousel' }, tags: ['Q1 always-on'] },
    { name: 'TikTok: trader day-in-the-life', st: 0, who: ['m-yoga'], due: 4, pri: 'normal', fields: { 'fd-channel': 'o-tt', 'fd-format': 'o-reel' } },
    { name: 'LinkedIn article: risk management for new traders', st: 0, who: ['m-laras'], due: 6, fields: { 'fd-channel': 'o-li', 'fd-format': 'o-article' } },
    { name: 'Static: Ramadan trading hours', st: 0, who: ['m-dimas'], due: 9, pri: 'high', fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-static' }, tags: ['Ramadan 2027'] },
    { name: 'YouTube short: how leverage works', st: 1, who: ['m-yoga'], due: -1, pri: 'urgent', fields: { 'fd-channel': 'o-yt', 'fd-format': 'o-reel' } },
    { name: 'Carousel: glossary of 10 trading terms', st: 3, who: ['m-dimas'], due: -3, fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-carousel' } },
    { name: 'Reels: market recap week 49', st: 3, who: ['m-nadia'], due: -5, fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-reel' } },
    { name: 'TikTok: myths about trading apps', st: 0, who: ['m-yoga', 'm-nadia'], due: 12, fields: { 'fd-channel': 'o-tt', 'fd-format': 'o-reel' } },
  ]);
  many('l-p5-todo', [
    { name: 'Monthly performance report November', st: 2, who: ['m-sekar'], due: 2, pri: 'high', desc: 'Reach, engagement rate, follower growth and top 5 posts per channel. Compare with October.',
      subs: [{ name: 'Pull Meta and TikTok data', st: 3, who: ['m-fajar'], due: -1 }, { name: 'Write insights and next steps', st: 1, who: ['m-sekar'], due: 1 }, { name: 'Design report deck', st: 0, who: ['m-dimas'], due: 2 }] },
    { name: 'Confirm December KOL list with client', st: 1, who: ['m-sekar'], due: 0, pri: 'urgent', comments: [['m-amel', 'We prefer finance creators with under 200k followers for this round.', 30]] },
    { name: 'Renew Meta ad account verification', st: 0, who: ['m-fajar'], due: 5, pri: 'normal' },
    { name: 'Archive November raw footage to Drive', st: 3, who: ['m-yoga'], due: -2 },
  ]);
  many('l-p5-mom', [
    { name: 'Weekly sync 1 Dec', st: 3, who: ['m-sekar'], due: -7, desc: 'Agreed: Ramadan content starts week 2 of January. KOL budget unchanged.' },
    { name: 'Weekly sync 8 Dec', st: 1, who: ['m-sekar'], due: 0 },
  ]);
  many('l-viro-brand', [
    { name: 'Master brand strategy deck v3', st: 2, who: [ME, 'm-laras'], due: 3, pri: 'high', tags: ['Strategy'],
      desc: 'Brand architecture for VIRO with Virobuild, Virofab and Viroliving. Incorporate feedback from the 22 Nov workshop.',
      check: [['Brand foundation', true], ['Identity system', true], ['Sub-brand identity', false], ['Governance section', false]],
      comments: [['m-laras', 'Sub-brand section is drafted. @Indra can you review positioning lines before Thursday?', 4]] },
    { name: 'Sub-brand logo explorations', st: 1, who: ['m-dimas'], due: 5, pri: 'normal' },
    { name: 'Brand governance guidelines', st: 0, who: ['m-laras'], due: 14 },
    { name: 'Stationery and company profile mockups', st: 0, who: ['m-dimas'], due: 18 },
  ]);
  many('l-viro-todo', [
    { name: 'Send invoice for strategy phase', st: 0, who: ['m-sekar'], due: 2, pri: 'normal' },
    { name: 'Book photo shoot at Virofab workshop', st: 1, who: ['m-yoga'], due: 8 },
  ]);
  many('l-idx-cal', [
    { name: 'Carousel: what is an IPO', st: 1, who: ['m-nadia'], due: 2, fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-carousel' } },
    { name: 'LinkedIn: year-end market highlights', st: 0, who: ['m-laras'], due: 10, pri: 'high', fields: { 'fd-channel': 'o-li', 'fd-format': 'o-article' } },
    { name: 'Reels: investing myths for Gen Z', st: 0, who: ['m-yoga'], due: 7, fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-reel' } },
    { name: 'Static: trading holiday schedule', st: 3, who: ['m-dimas'], due: -4, fields: { 'fd-channel': 'o-ig', 'fd-format': 'o-static' } },
  ]);
  many('l-idx-todo', [
    { name: 'Apply new co-branded design system to templates', st: 1, who: ['m-dimas'], due: 4, pri: 'high' },
    { name: 'Content approval flow with IDX comms team', st: 0, who: ['m-sekar'], due: 6 },
  ]);
  many('l-pgn-todo', [
    { name: 'Personal branding workshop for directors', st: 1, who: [ME, 'm-sekar'], due: 9, pri: 'high', tags: ['Workshop'],
      check: [['Confirm attendees', true], ['Finalize slides', false], ['Print quiz cards', false]] },
    { name: 'LinkedIn profile audit, 6 directors', st: 0, who: ['m-laras'], due: 11 },
  ]);
  many('l-pgn-rep', [{ name: 'Q4 social media report', st: 0, who: ['m-fajar'], due: 20 }]);
  many('l-hq-events', [
    { name: 'Year-end party venue booking', st: 1, who: ['m-sekar'], due: 3, pri: 'normal' },
    { name: 'Krona 2027 kickoff agenda', st: 0, who: [ME], due: 25, pri: 'high' },
  ]);
  many('l-hq-ops', [
    { name: 'Move archived clients out of ClickUp', st: 0, who: ['m-fajar'], due: 30, tags: ['K-OS'] },
    { name: 'Renew Google Workspace licences', st: 0, who: ['m-fajar'], due: -2, pri: 'urgent' },
    { name: 'Update employee handbook 2027', st: 1, who: ['m-sekar'], due: 15 },
  ]);
  many('l-design-req', [
    { name: 'Plus 500 Ramadan key visual', st: 1, who: ['m-dimas'], due: 6, pri: 'high', fields: { 'fd-link': 'https://drive.google.com' } },
    { name: 'Viro sub-brand logos', st: 2, who: ['m-dimas'], due: 4, pri: 'normal' },
    { name: 'IDX carousel template set', st: 3, who: ['m-dimas', 'm-nadia'], due: 2 },
    { name: 'Krona Insights article covers', st: 0, who: ['m-yoga'], due: 8 },
    { name: 'PGN LNG workshop slides', st: 4, who: ['m-dimas'], due: -6 },
  ]);
  many('l-biz-pipe', [
    { name: 'Ikapharmindo: 4-brand 2027 retainer', st: 1, who: [ME, 'm-sekar'], due: 5, pri: 'urgent', fields: { 'fd-value': 2400000000 }, tags: ['Pitch'] },
    { name: 'Royal Brunei Airlines: CDP proposal', st: 2, who: [ME], due: 12, pri: 'high', fields: { 'fd-value': 1800000000 } },
    { name: 'STARLUX: 2027 social retainer', st: 1, who: ['m-sekar'], due: 9, fields: { 'fd-value': 960000000 } },
    { name: 'UNDP FAST project: ISPO and cocoa', st: 1, who: [ME, 'm-laras'], due: 20, pri: 'high', fields: { 'fd-value': 1250000000 } },
    { name: 'Regional bank: SEO audit', st: 0, who: ['m-fajar'], due: 15, fields: { 'fd-value': 180000000 } },
    { name: 'Hotel group: website revamp', st: 3, who: ['m-sekar'], due: -10, fields: { 'fd-value': 650000000 } },
  ]);
  many('l-biz-inv', [
    { name: 'Chase overdue invoice, PGN LNG', st: 1, who: ['m-sekar'], due: -1, pri: 'high' },
    { name: 'Issue December invoices', st: 0, who: ['m-sekar'], due: 7 },
  ]);
  many('l-ceo-notes', [
    { name: 'Singapore entity: bank account documents', st: 1, who: [ME], due: 4, pri: 'high' },
    { name: 'Review K-OS build plan with team', st: 0, who: [ME], due: 1, pri: 'normal', tags: ['K-OS'] },
  ]);

  const byName = (n: string) => tasks.find((t) => t.name === n)!.id;
  const notices: Notice[] = [
    { id: uid('n-'), taskId: byName('Master brand strategy deck v3'), actorId: 'm-laras', text: 'mentioned you: "can you review positioning lines before Thursday?"', at: iso(4), read: false },
    { id: uid('n-'), taskId: byName('Ikapharmindo: 4-brand 2027 retainer'), actorId: 'm-sekar', text: 'changed status to Proposal sent', at: iso(7), read: false },
    { id: uid('n-'), taskId: byName('Personal branding workshop for directors'), actorId: 'm-sekar', text: 'completed checklist item "Confirm attendees"', at: iso(26), read: false },
    { id: uid('n-'), taskId: byName('Royal Brunei Airlines: CDP proposal'), actorId: 'm-sekar', text: 'moved this to Negotiation', at: iso(50), read: true },
    { id: uid('n-'), taskId: byName('Singapore entity: bank account documents'), actorId: 'm-fajar', text: 'assigned you', at: iso(80), read: true },
  ];

  return { members, spaces, folders, lists, tasks, notices, nextKey: key };
}
