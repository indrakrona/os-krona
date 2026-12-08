# K-OS by Krona.

Krona's own work management app, modelled on ClickUp's core: Spaces, Folders, Lists and Tasks, with List, Board and Calendar views. This is the front end of v0. It saves data in the browser (localStorage) until the API from the build plan exists.

## Run it

```bash
npm install
npm run dev      # local development at http://localhost:5173
npm run build    # type-check, then build one self-contained dist/index.html
```

## What works

- Hierarchy: spaces (public or private), folders, lists. Create, rename, delete, favourites. "Krona client template" folders come with Content Calendar, To-Dos, MoM and Documents.
- Statuses per space or per list, with inheritance (list, then folder, then space) and four groups: not started, active, done, closed. Tasks are remapped by name, then group, when a workflow changes or a task moves.
- Custom fields per list: dropdown, text, number, money (Rp), date, checkbox, link.
- Views over any scope (list, folder, space, everything): List with inline edits, bulk actions and inline add; Board with drag and drop between columns; Calendar with drag to reschedule and a "no due date" tray. Filter, group (status, assignee, priority), sort and show closed.
- Task panel: status, assignees, start and due dates, priority, tags, custom fields, description, subtasks, checklist, comments with @mentions, and an activity log written automatically from every change.
- My work (your tasks by overdue, today, next 7 days, later), Inbox, Cmd/Ctrl+K search, undo for deletes, hash links to any list, light and dark themes, phone layout.

## Code map

| Path | Holds |
| --- | --- |
| `src/types.ts` | Data model (mirrors the build plan's tables) |
| `src/store.ts` | Zustand store: data, UI state, every action, status inheritance and activity logging |
| `src/data/seed.ts` | Sample workspace, dated relative to today |
| `src/lib/view.ts` | The view engine: scope, filter, group, sort, and what a drop into a group changes |
| `src/components/` | Sidebar, location view with toolbar, cells, task panel, home, inbox, search, dialogs |
| `src/components/views/` | List, Board and Calendar |
| `src/styles.css` | Krona. design tokens and every component style |

## Next, per the build plan

Replace `store.ts` persistence with the NestJS + PostgreSQL API (the actions map one to one to endpoints), add sign-in and roles, realtime updates, email notifications and the ClickUp importer.
