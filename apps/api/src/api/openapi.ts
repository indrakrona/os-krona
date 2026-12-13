import { EVENTS } from './webhooks.service';
import { KEY_RATE } from './keys.service';

/** The public API, described as OpenAPI 3.1. Served at /api/v1/openapi.json and shown at /api/docs. */
export function openapi(baseUrl: string) {
  const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
  const taskRef = { name: 'ref', in: 'path', required: true, description: 'The task number (KR-123 or 123) or its id', schema: { type: 'string' } };
  const ok = (schema: object, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
  const body = (schema: object) => ({ required: true, content: { 'application/json': { schema } } });
  const errors = { '400': { description: 'Something in the request is not right; "message" says what' }, '401': { description: 'Missing, revoked or expired key' }, '403': { description: 'The key cannot do this (read-only key, or no access)' }, '404': { description: 'Not found, or not something this person can open' }, '429': { description: `More than ${KEY_RATE} requests in a minute` } };
  const taskWrite = {
    type: 'object',
    properties: {
      list: { type: 'string', description: 'List id. Required when creating; when updating, moves the task to this list' },
      name: { type: 'string' },
      description: { type: 'string', description: 'Markdown' },
      status: { type: 'string', description: 'Status name or id in the list, or "done"' },
      priority: { type: ['string', 'null'], enum: ['urgent', 'high', 'normal', 'low', null] },
      startDate: { type: ['string', 'null'], format: 'date' },
      dueDate: { type: ['string', 'null'], format: 'date' },
      assignees: { type: 'array', items: { type: 'string' }, description: 'People ids or emails, or "me"' },
      tags: { type: 'array', items: { type: 'string' } },
      fields: { type: 'object', description: 'Custom field values by field id (see GET /lists/{id})' },
      parent: { type: 'string', description: 'Creating only: make it a subtask of this task (same list)' },
    },
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'K-OS API',
      version: '1.0.0',
      description:
        'Read and change work in K-OS from other platforms. Every request acts as the person who made the API key and sees only what they can open in K-OS. Changes are recorded in the task history under their name and notify people just as in the app. Dates are YYYY-MM-DD (Jakarta time).',
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    security: [{ apiKey: [] }],
    paths: {
      '/me': { get: { summary: 'Who the key acts as', tags: ['Basics'], responses: { '200': ok({ type: 'object' }), ...errors } } },
      '/people': { get: { summary: 'People in the workspace', tags: ['Basics'], responses: { '200': ok({ type: 'object', properties: { people: { type: 'array', items: ref('Person') } } }), ...errors } } },
      '/spaces': {
        get: {
          summary: 'Spaces, folders and lists you can open, with each list’s statuses',
          tags: ['Places'],
          parameters: [{ name: 'includeArchived', in: 'query', schema: { type: 'boolean' } }],
          responses: { '200': ok({ type: 'object' }), ...errors },
        },
      },
      '/lists/{id}': { get: { summary: 'One list, with its statuses and custom fields', tags: ['Places'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': ok({ type: 'object' }), ...errors } } },
      '/tasks': {
        get: {
          summary: 'Find tasks',
          description: 'Newest first. With updatedSince, in the order they changed: keep the time of your last call and pass it next time to get only what changed. Page with cursor.',
          tags: ['Tasks'],
          parameters: [
            { name: 'list', in: 'query', schema: { type: 'string' } },
            { name: 'folder', in: 'query', schema: { type: 'string' } },
            { name: 'space', in: 'query', schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'done', 'all'], default: 'all' } },
            { name: 'assignee', in: 'query', description: 'Person id, email, or "me"', schema: { type: 'string' } },
            { name: 'q', in: 'query', description: 'Words in the name or description', schema: { type: 'string' } },
            { name: 'dueBefore', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'updatedSince', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'includeArchived', in: 'query', schema: { type: 'boolean' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
            { name: 'cursor', in: 'query', description: 'nextCursor from the previous page', schema: { type: 'string' } },
          ],
          responses: { '200': ok({ type: 'object', properties: { tasks: { type: 'array', items: ref('Task') }, nextCursor: { type: ['string', 'null'] } } }), ...errors },
        },
        post: { summary: 'Create a task (write key)', tags: ['Tasks'], requestBody: body({ ...taskWrite, required: ['list', 'name'] }), responses: { '201': ok(ref('Task'), 'Created'), ...errors } },
      },
      '/tasks/{ref}': {
        get: { summary: 'One task, with comments and files', tags: ['Tasks'], parameters: [taskRef], responses: { '200': ok(ref('Task')), ...errors } },
        patch: { summary: 'Change a task (write key); send only what changes', tags: ['Tasks'], parameters: [taskRef], requestBody: body(taskWrite), responses: { '200': ok(ref('Task')), ...errors } },
        delete: { summary: 'Delete a task (write key; needs full access to its list). It can be restored in the app.', tags: ['Tasks'], parameters: [taskRef], responses: { '200': ok({ type: 'object' }), ...errors } },
      },
      '/tasks/{ref}/comments': {
        post: { summary: 'Comment on a task (write key). @FirstName mentions notify people.', tags: ['Tasks'], parameters: [taskRef], requestBody: body({ type: 'object', required: ['body'], properties: { body: { type: 'string' } } }), responses: { '201': ok(ref('Comment'), 'Created'), ...errors } },
      },
      '/tasks/{ref}/time': {
        get: { summary: 'Time tracked on a task', tags: ['Tasks'], parameters: [taskRef], responses: { '200': ok({ type: 'object' }), ...errors } },
        post: {
          summary: 'Log time on a task (write key)',
          tags: ['Tasks'],
          parameters: [taskRef],
          requestBody: body({ type: 'object', required: ['minutes'], properties: { minutes: { type: 'integer', minimum: 1, maximum: 1440 }, date: { type: 'string', format: 'date' }, note: { type: 'string' } } }),
          responses: { '201': ok({ type: 'object' }, 'Created'), ...errors },
        },
      },
      '/webhooks': {
        get: { summary: 'Webhooks, with their recent deliveries (owners and admins)', tags: ['Webhooks'], responses: { '200': ok({ type: 'array', items: ref('Webhook') }), ...errors } },
        post: {
          summary: 'Add a webhook (owners and admins, write key). The answer holds the signing secret, shown only once.',
          tags: ['Webhooks'],
          requestBody: body({
            type: 'object',
            required: ['name', 'url', 'events'],
            properties: {
              name: { type: 'string' },
              url: { type: 'string', description: 'A public https address' },
              events: { type: 'array', items: { type: 'string', enum: [...EVENTS, '*'] } },
              locationType: { type: 'string', enum: ['space', 'folder', 'list'] },
              locationId: { type: 'string', description: 'Only events from this space, folder or list' },
            },
          }),
          responses: { '201': ok(ref('Webhook'), 'Created'), ...errors },
        },
      },
      '/webhooks/{id}': {
        patch: { summary: 'Change a webhook; "active": true switches a stopped one back on', tags: ['Webhooks'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object' }), responses: { '200': ok(ref('Webhook')), ...errors } },
        delete: { summary: 'Remove a webhook', tags: ['Webhooks'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': ok({ type: 'object' }), ...errors } },
      },
      '/webhooks/{id}/ping': { post: { summary: 'Send a test event now', tags: ['Webhooks'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': ok({ type: 'object' }), ...errors } } },
    },
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer kos_… Make a key in K-OS under your profile → API keys.' } },
      schemas: {
        Person: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, email: { type: ['string', 'null'] } } },
        Comment: { type: 'object', properties: { id: { type: 'string' }, author: ref('Person'), body: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' } } },
        Task: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            ref: { type: 'string', examples: ['KR-123'] },
            name: { type: 'string' },
            description: { type: 'string', description: 'Markdown. In lists of tasks, only for tasks already loaded in full; GET /tasks/{ref} always has it' },
            status: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, group: { type: 'string', enum: ['notstarted', 'active', 'done', 'closed'] } } },
            done: { type: 'boolean' },
            priority: { type: ['string', 'null'] },
            startDate: { type: ['string', 'null'], format: 'date' },
            dueDate: { type: ['string', 'null'], format: 'date' },
            assignees: { type: 'array', items: ref('Person') },
            tags: { type: 'array', items: { type: 'string' } },
            fields: { type: 'object' },
            parentId: { type: ['string', 'null'] },
            list: { type: 'object' },
            folder: { type: ['object', 'null'] },
            space: { type: ['object', 'null'] },
            path: { type: 'string', examples: ['CLIENTS / Plus 500 / Content Calendar'] },
            timeSpentMinutes: { type: 'integer' },
            archived: { type: 'boolean' },
            url: { type: 'string', description: 'Opens the task in K-OS' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Webhook: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, url: { type: 'string' }, events: { type: 'array', items: { type: 'string' } }, active: { type: 'boolean' }, secret: { type: 'string', description: 'Only when the webhook is created' }, deliveries: { type: 'array', items: { type: 'object' } } } },
      },
    },
  };
}
