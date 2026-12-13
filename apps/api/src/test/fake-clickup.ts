import type { Fetch } from '../importer/clickup';

/** A tiny stand-in for the ClickUp API v2, shaped like its real responses. */
export function fakeClickUp(): Fetch {
  const due = String(Date.UTC(2026, 11, 20, 5)); // noon in Jakarta on 20 Dec 2026
  const routes: Record<string, unknown> = {
    '/team': {
      teams: [
        {
          id: '900',
          name: 'Krona Workspace',
          members: [
            { user: { id: 11, username: 'Sekar', email: 'Sekar@krona.co.id', role: 3 } },
            { user: { id: 12, username: 'Dimas Pratama', email: 'dimas@krona.co.id', role: 3 } },
          ],
        },
      ],
    },
    '/team/900/space?archived=false': {
      spaces: [
        { id: 's1', name: 'CLIENTS', private: false, statuses: [{ status: 'to do', type: 'open', orderindex: 0, color: '#d3d3d3' }, { status: 'in progress', type: 'custom', orderindex: 1, color: '#4194f6' }, { status: 'complete', type: 'closed', orderindex: 2, color: '#6bc950' }] },
        { id: 's2', name: 'ARCHIVES / PAST CLIENTS', private: false, statuses: [] },
      ],
    },
    '/space/s1/folder?archived=false': { folders: [{ id: 'f1', name: 'Hanwa', orderindex: 0, override_statuses: false, lists: [{ id: 'L1', name: 'Content Calendar (CU)', orderindex: 0 }] }] },
    '/space/s1/list?archived=false': { lists: [{ id: 'L2', name: 'Ops (CU)', orderindex: 1 }] },
    '/list/L1': { id: 'L1', name: 'Content Calendar (CU)', override_statuses: true, statuses: [{ status: 'Open', type: 'open', orderindex: 0, color: '#d3d3d3' }, { status: 'designing', type: 'custom', orderindex: 1, color: '#a875ff' }, { status: 'complete', type: 'closed', orderindex: 2, color: '#6bc950' }] },
    '/list/L2': { id: 'L2', name: 'Ops (CU)', override_statuses: false },
    '/list/L1/field': { fields: [{ id: 'cf1', name: 'Channel', type: 'drop_down', type_config: { options: [{ id: 'op1', name: 'Instagram', orderindex: 0, color: '#7b5cd6' }, { id: 'op2', name: 'TikTok', orderindex: 1, color: '#16171d' }] } }] },
    '/list/L2/field': { fields: [] },
    '/list/L1/task?archived=false&subtasks=true&include_closed=true&page=0': {
      last_page: true,
      tasks: [
        { id: 'T2', name: 'Storyboard', parent: 'T1', status: { status: 'open', type: 'open' }, orderindex: '2', assignees: [], custom_fields: [] },
        {
          id: 'T1',
          custom_id: 'KRN-12',
          dependencies: [{ task_id: 'T3', depends_on: 'T1', type: 1 }],
          name: 'Hanwa launch reel',
          text_content: 'Hook in 2 seconds',
          parent: null,
          status: { status: 'designing', type: 'custom' },
          orderindex: '1',
          date_created: String(Date.UTC(2026, 10, 1)),
          creator: { id: 12, email: 'dimas@krona.co.id' },
          assignees: [{ id: 11, email: 'sekar@krona.co.id' }],
          watchers: [{ id: 12, email: 'dimas@krona.co.id' }],
          priority: { priority: 'high' },
          due_date: due,
          start_date: null,
          tags: [{ name: 'launch' }],
          custom_fields: [{ id: 'cf1', value: 1 }],
          checklists: [{ name: 'Checklist', items: [{ name: 'Script', resolved: true }, { name: 'Edit', resolved: false }] }],
        },
      ],
    },
    '/list/L2/task?archived=false&subtasks=true&include_closed=true&page=0': {
      last_page: true,
      tasks: [{ id: 'T3', name: 'Renew licences', parent: null, status: { status: 'complete', type: 'closed' }, assignees: [{ id: 12, email: 'dimas@krona.co.id' }], custom_fields: [], dependencies: [{ task_id: 'T3', depends_on: 'T1', type: 0 }, { task_id: 'T3', depends_on: 'NOT-IMPORTED', type: 0 }] }],
    },
    '/task/T1/comment': { comments: [{ id: 'c1', reply_count: 1, comment_text: 'Client wants a faster cut', user: { id: 12, email: 'dimas@krona.co.id' }, date: String(Date.UTC(2026, 10, 2)) }] },
    '/task/T2/comment': { comments: [] },
    '/task/T3/comment': { comments: [] },
  };
  return async (url, init) => {
    const path = url.replace('https://api.clickup.com/api/v2', '').replace(/&date_updated_gt=\d+/, '').replace('&include_markdown_description=true', '');
    const auth = init?.headers?.Authorization;
    const headers = { get: () => null };
    if (auth !== 'pk_test_123') return { ok: false, status: 401, headers, json: async () => ({}) };
    // ClickUp Docs (API v3).
    if (url.startsWith('https://api.clickup.com/api/v3')) {
      const v3 = url.replace('https://api.clickup.com/api/v3', '');
      const ok = (body: unknown) => ({ ok: true, status: 200, headers, json: async () => body });
      if (v3.startsWith('/workspaces/900/docs?')) {
        const archived = v3.includes('archived=true');
        return ok({
          docs: archived ? [{ id: 'D2', name: 'Old SOP', archived: true, parent: { id: '900', type: 7 } }] : [{ id: 'D1', name: 'Brand guide', parent: { id: 'S1', type: 4 }, date_updated: String(Date.UTC(2026, 10, 1)) }, { id: 'D3', name: 'Doc', parent: { id: 'T1', type: 1 } }],
          next_cursor: null,
        });
      }
      if (v3.startsWith('/workspaces/900/docs/D1/pages')) return ok([{ id: 'P1', name: 'Logo', content: '# Use\n\n- **Coral** on ink\n- [site](https://krona.co.id)', pages: [{ id: 'P2', name: 'Spacing', content: 'Keep 8px.' }] }, { id: 'P3', name: 'Voice', content: 'Plain words.' }]);
      if (v3.startsWith('/workspaces/900/docs/D3/pages')) return ok([{ id: 'P8', name: '', content: 'Cut notes' }]);
      if (v3.startsWith('/workspaces/900/docs/D2/pages')) return ok([{ id: 'P9', name: 'Old SOP', content: 'Retired.' }]);
      return { ok: false, status: 404, headers, json: async () => ({}) };
    }
    // Read-only audit: every task across the workspace (live, then archived), time entries, and empty archived places.
    const team = path.match(/^\/team\/900\/task\?page=(\d+)&include_closed=true&subtasks=true&archived=(true|false)/);
    if (team) {
      const tasks =
        team[2] === 'false' && team[1] === '0'
          ? [
              { id: 'T1', name: 'Hanwa launch reel', status: { status: 'designing', type: 'custom' }, list: { id: 'L1' }, assignees: [{ id: 11 }], attachments: [{ id: 'a1', size: 2097152 }] },
              { id: 'T2', name: 'Storyboard', status: { status: 'open', type: 'open' }, list: { id: 'L1' }, parent: 'T1', assignees: [] },
              { id: 'T3', name: 'Renew licences', status: { status: 'complete', type: 'closed' }, list: { id: 'L2' }, assignees: [{ id: 12 }] },
              { id: 'T8', name: 'Added in ClickUp since', status: { status: 'to do', type: 'open' }, list: { id: 'L2' }, assignees: [] },
            ]
          : team[2] === 'true' && team[1] === '0'
            ? [{ id: 'T9', name: 'Archived in ClickUp', status: { status: 'to do', type: 'open' }, list: { id: 'L2' }, archived: true }]
            : [];
      return { ok: true, status: 200, headers, json: async () => ({ tasks, last_page: true }) };
    }
    if (/^\/team\/900\/time_entries/.test(path)) return { ok: true, status: 200, headers, json: async () => ({ data: (() => { const q = new URLSearchParams(path.split('?')[1]); const at = Date.UTC(2026, 2, 3, 2); return Number(q.get('start_date')) <= at && at <= Number(q.get('end_date')); })() ? [{ id: 'TE1', task: { id: 'T1' }, user: { id: 12, email: 'dimas@krona.co.id' }, start: String(Date.UTC(2026, 2, 3, 2)), end: String(Date.UTC(2026, 2, 3, 3, 30)), duration: '5400000', description: 'Edit' }] : [] }) };
    if (/^\/team\/900\/space\?archived=true$/.test(path)) return { ok: true, status: 200, headers, json: async () => ({ spaces: [{ id: 's9', name: 'Old projects (archived)' }] }) };
    if (/\/(folder|list)\?archived=(true|false)$/.test(path) && !(path in routes)) return { ok: true, status: 200, headers, json: async () => ({ folders: [], lists: [] }) };
    // Archived tasks in a list: one archived task in Ops, none elsewhere.
    const archTasks = path.match(/^\/list\/(\w+)\/task\?archived=true/);
    if (archTasks) return { ok: true, status: 200, headers, json: async () => ({ last_page: true, tasks: archTasks[1] === 'L2' && path.includes('page=0') ? [{ id: 'T9', name: 'Archived in ClickUp', parent: null, status: { status: 'to do', type: 'open' }, assignees: [], custom_fields: [] }] : [] }) };
    if (/^\/comment\/\w+\/reply$/.test(path)) return { ok: true, status: 200, headers, json: async () => ({ comments: [{ id: 'R1', comment_text: 'Agreed, shorter cut', user: { id: 12, email: 'dimas@krona.co.id' }, date: String(Date.UTC(2026, 10, 3)) }] }) };
    if (/^\/task\/\w+\/comment$/.test(path) && !(path in routes)) return { ok: true, status: 200, headers, json: async () => ({ comments: [] }) };
    if (!(path in routes)) return { ok: false, status: 404, headers, json: async () => ({ err: path }) };
    return { ok: true, status: 200, headers, json: async () => JSON.parse(JSON.stringify(routes[path])) };
  };
}
