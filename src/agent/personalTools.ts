import { z } from 'zod'
import { TODO_PRIORITY_LEVELS, LEGACY_PRIORITY_ALIAS } from '@/modules/todo/priority'
import type { PERSONAL_ACTION_RISK } from '@/commands/personal'

const id = z.string().min(1).max(240)
const time = z.union([z.number().positive(), z.string().min(10).max(80)])
const context = { requestId: z.string().regex(/^[A-Za-z0-9:_-]{8,128}$/), generation: id }
export const RECORD_TABLES = ['activities', 'customers', 'projects', 'todos', 'transactions', 'notes', 'attachments'] as const
const recordTable = z.enum(RECORD_TABLES)
const aliases = z.array(z.string().min(1).max(120)).max(50).optional()
const money = z.object({ key: id.optional(), existingId: id.optional(), fact: z.enum(['occurred', 'quote', 'invoice', 'expected']).optional(), amountMinor: z.number().int().positive().optional(), currency: z.enum(['CNY', 'USD', 'EUR']).optional(), ledgerId: id.optional(), type: z.enum(['income', 'expense']).optional(), summary: z.string().max(240).optional(), occurredAt: time.optional(), status: z.enum(['已结算', '待对账']).optional(), duplicateDecision: z.literal('new').optional(), note: z.string().max(2000).optional(), channel: z.string().max(120).optional() }).strict()
const activity = z.object({ key: id, title: z.string().min(1).max(240), summary: z.string().max(4000).optional(), occurredAt: time, occurredUntil: time.nullable().optional(), timePrecision: z.enum(['date', 'minute', 'range']), timeZone: z.string().max(80).optional(), category: z.string().max(60).optional(), tags: aliases, contactIds: z.array(id).max(50).optional(), topicIds: z.array(id).max(50).optional(), sourceText: z.string().max(8000).optional(), transactions: z.array(money).max(20).optional(), tasks: z.array(z.object({ key: id.optional(), existingId: id.optional(), title: z.string().max(240).optional(), desc: z.string().max(4000).optional(), priority: z.enum(['high', 'mid', 'low', 'none']).optional(), dueAt: time.nullable().optional() }).strict()).max(20).optional(), relations: z.array(z.object({fromContactId:id,toContactId:id,label:z.string().min(1).max(120),category:z.enum(['project','event','finance','person','other']).optional()}).strict()).max(20).optional(), records: z.array(z.object({ table: z.enum(['notes', 'attachments']), id }).strict()).max(50).optional() }).strict()
export const captureInputSchema = z.object({ referenceAt: z.number().positive().optional(), timeZone: z.string().max(80).optional(), contacts: z.array(z.object({ key: id, id: id.optional(), name: z.string().max(120).optional(), aliases, preferredName: z.string().max(120).optional(), contactType: z.enum(['person', 'organization', 'unspecified']).optional(), company: z.string().max(120).optional(), title:z.string().max(120).optional(),phone:z.string().max(120).optional(),wechat:z.string().max(120).optional(),email:z.string().max(240).optional(),address:z.string().max(500).optional() }).strict()).max(50).optional(), topics: z.array(z.object({ key: id, id: id.optional(), name: z.string().max(160).optional(), aliases }).strict()).max(50).optional(), activities: z.array(activity).min(1).max(20) }).strict()
const page = { generation: id.optional(), cursor: z.string().max(2000).optional(), limit: z.number().int().min(1).max(50).optional() }
const dateRange = { from: time.optional(), to: time.optional(), timeZone: z.string().max(80).optional() }
const association = { contactId: id.optional(), topicId: id.optional() }
const q = z.string().max(120).optional()
const resolve = { ...page, id: id.optional(), query: z.string().min(1).max(120).optional() }
const querySchemas = {
  resolve_contacts: z.strictObject({ ...resolve, identity: z.string().max(240).optional() }),
  resolve_topics: z.strictObject(resolve),
  search_activities: z.strictObject({
    ...page, ...dateRange, ...association, q, category: z.string().max(60).optional(),
    sourceType: z.enum(['activity', 'task_change', 'legacy_finance']).optional(),
  }),
  get_operation: z.strictObject({ ...page, operationId: id.optional(), requestId: id.optional(), view: z.literal('effects').optional() }),
  list_operations: z.strictObject({ ...page, status: z.enum(['awaiting_confirmation', 'committed', 'cancelled', 'expired']).optional() }),
  get_contact_context: z.strictObject({ ...page, ...dateRange, id }),
  query_tasks: z.strictObject({
    ...page, ...association, q, customerId: id.optional(), projectId: id.optional(),
    status: z.enum(['todo', 'done', 'voided', 'all']).optional(),
    priority: z.enum([...TODO_PRIORITY_LEVELS, ...Object.keys(LEGACY_PRIORITY_ALIAS)]).optional(),
    due: z.enum(['undated', 'today', 'overdue', 'all']).optional(),
    undatedLast: z.boolean().describe('将没有截止日期的待办排在最后。').optional(),
    timeZone: z.enum(['Asia/Shanghai', 'UTC']).optional(), referenceAt: z.number().positive().optional(),
  }),
  query_finance: z.strictObject({
    ...page, ...association, ...dateRange, q, status: z.string().max(40).optional(),
    type: z.enum(['income', 'expense']).optional(), ledgerId: id.optional(),
  }),
  get_record: z.strictObject({
    ...page, table: recordTable, id, view: z.enum(['relations', 'history']).optional(),
    fields: z.array(z.enum(['markdown', 'summary', 'desc', 'note', 'phone', 'email', 'wechat', 'address', 'company', 'title'])).max(10).optional(),
    bodyOffset: z.number().int().min(0).optional(), bodyLimit: z.number().int().min(1).max(4000).optional(),
    includeSource: z.boolean().optional(), sourceOffset: z.number().int().min(0).optional(),
    sourceLimit: z.number().int().min(1).max(4000).optional(), revision: z.number().int().nonnegative().optional(),
  }),
  query_graph: z.strictObject({ ...page, ...dateRange, table: recordTable.optional(), id, depth: z.number().int().min(1).max(2).optional() }),
}
const target = z.object({ table: recordTable, id, expectedRev: z.number().int().nonnegative() }).strict()
export const ACTION_SCHEMAS = {
  capture: captureInputSchema,
  amend: z.object({ changes: z.array(z.object({ table: target.shape.table, id, expectedRev: z.number().int().nonnegative(), timeZone:z.string().max(80).optional(), patch: z.record(z.string(), z.unknown()), contactIds: z.array(id).max(50).optional(), topicIds: z.array(id).max(50).optional() }).strict()).min(1).max(50) }).strict(),
  undo: z.object({ operationId: id, effectIds: z.array(id).min(1).max(500).optional() }).strict(),
  merge: z.object({ sourceId: id, targetId: id, sourceRev: z.number().int(), targetRev: z.number().int() }).strict(),
  delete: z.object({ targets: z.array(target).min(1).max(100) }).strict(),
  purge: z.object({ targets: z.array(target).min(1).max(100) }).strict(),
} satisfies Record<keyof typeof PERSONAL_ACTION_RISK, z.ZodType>
export const COMMIT_OPERATION = 'commit_operation'
export const PERSONAL_TOOLS = [
  { name: 'cancel_operation', schema: z.strictObject(context), risk: 'low', domain: 'read', readOnly: false, kind: 'cancel' },
  { name: COMMIT_OPERATION, schema: z.strictObject({
    ...context, previewId: id,
    confirmToken: z.string().min(1).describe('首次提交须携有效票据。无票时只可核对原已提交回执。').optional(),
  }), risk: 'high', domain: 'read', readOnly: false, kind: 'commit' },
  ...Object.entries(querySchemas).map(([name, schema]) => ({ name, schema, risk: 'low', domain: 'read', readOnly: true, kind: 'query' } as const)),
  ...Object.entries(ACTION_SCHEMAS).map(([action, input]) => ({
    name: 'preview_' + action, schema: z.strictObject({ ...context, input }), risk: 'low', domain: 'read', readOnly: false, kind: 'preview', action,
  } as const)),
] as const
export const PERSONAL_TOOL_MAP = new Map(PERSONAL_TOOLS.map(t => [t.name, t]))
