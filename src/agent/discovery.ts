import { TABLE_DOMAIN, writePolicyDomain } from '@/commands/core'
import { PERSONAL_TOOL_MAP, RECORD_TABLES } from './personalTools'

export interface AgentToolPrincipal {
  agentKey?: string
  capabilities?: string[]
  agentDomains?: Record<string, boolean>
}

const resolveDomains: Readonly<Record<string, string>> = {
  customer: 'crm', project: 'project', todo: 'todo', ledger: 'fin',
  habit: 'habit', note: 'note', noteFolder: 'note',
}
const legacyReadDomains: Readonly<Record<string, string>> = {
  getCustomer: 'crm', listTransactions: 'fin', listLedgers: 'fin', listHabits: 'habit',
  listProjects: 'project', listNotes: 'note', listNoteFolders: 'note', listLinks: 'link',
}

export function legacyReadDomain(name: string, type: string): string | undefined {
  return name === 'resolveEntity' ? resolveDomains[type] : legacyReadDomains[name]
}

const recordDomains = RECORD_TABLES.map(table => TABLE_DOMAIN[table])
const amendDomains = recordDomains.filter(domain => domain !== 'attachment')
const undoDomains = [...recordDomains, 'link']
const feedDomains = ['activity', 'todo', 'fin']
const resolvableDomains = [...new Set(Object.values(resolveDomains))]

// 只记录无条件发生的跨域读取。按参数或数据触发的级联仍由 PB 逐项授权。
const legacyWriteReads: Readonly<Record<string, readonly string[]>> = {
  crm_deleteCustomer: ['activity', 'link', 'todo', 'project'],
  project_deleteProject: ['activity', 'link', 'todo', 'note'],
  todo_deleteTodo: ['link'],
  fin_recordTransaction: ['link'],
  fin_deleteTransaction: ['link'],
  note_createNote: ['link'],
  note_deleteNote: ['link'],
}

/** 对已核验凭据计算当次发现范围。工具入参和逐项执行权限仍由执行器与 PB 校验。 */
export function agentToolVisibility(principal: AgentToolPrincipal, deployed: Record<string, boolean>) {
  const capabilities = new Set(principal.capabilities)
  const canRead = (domain: string) => capabilities.has(domain + ':read')
  const canWrite = (domain: string) => {
    const policy = writePolicyDomain(domain)
    return canRead(domain) && capabilities.has(domain + ':write') &&
      deployed[policy] === true && principal.agentDomains?.[policy] === true
  }
  const previews = {
    capture: canWrite('activity'),
    amend: amendDomains.some(canWrite),
    undo: undoDomains.some(canWrite),
    merge: canWrite('crm'),
    delete: recordDomains.some(canWrite),
    purge: recordDomains.some(canWrite),
  } as Record<string, boolean>
  const canCommit = Object.values(previews).some(Boolean)
  const canCancel = undoDomains.some(domain => canRead(domain) && capabilities.has(domain + ':write'))

  return (name: string, domain: string) => {
    const personal = PERSONAL_TOOL_MAP.get(name)
    if (personal?.kind === 'preview') return previews[personal.action] === true
    if (personal?.kind === 'commit') return canCommit
    // 撤回可能清理旧部署策略下创建的待确认项，只绑定于原客户端。
    if (personal?.kind === 'cancel') return canCancel
    switch (name) {
      case 'resolve_contacts':
      case 'get_contact_context': return canRead('crm')
      case 'resolve_topics': return canRead('project')
      case 'search_activities': return feedDomains.some(canRead)
      case 'get_record':
      case 'query_graph': return recordDomains.some(canRead)
      case 'get_operation':
      case 'list_operations': return canRead('operation')
      case 'query_tasks': return canRead('todo')
      case 'query_finance': return canRead('fin')
      case 'resolveEntity': return resolvableDomains.some(canRead)
      case 'getCustomer': return canRead('crm') && canRead('link')
      case 'searchEntities': return false // 兼容全域搜索不对有限凭据开放。
      case 'link_link': return canWrite('link') && resolvableDomains.some(canRead)
      // 同一独立凭据只发现通用入口。旧名仍按原 CRM 部署开关处理已发布的调用与回执。
      case 'crm_addRelation': return false
      case 'crm_addInteraction': return ['crm', 'activity', 'link'].every(canWrite)
      default: {
        const readDomain = legacyReadDomain(name, '')
        if (readDomain) return canRead(readDomain)
        if (domain === 'read') return false
        return canWrite(domain) && (legacyWriteReads[name] ?? []).every(canRead)
      }
    }
  }
}
