import { describe, expect, it } from 'vitest'
import { BUSINESS_TABLES, validateRecord, validateRetiredFeatureWrite, type Row, type Write } from '../core'
import { LEGACY_CONTACT_PREFERENCES_ID } from '../retiredFeatures'
import { SYNC_TABLES } from '@/sync/remoteNormalize'

const historic: Record<string, Row> = {
  habits: { id: 'h1', name: '旧习惯', schedule: '每日', createdAt: 1, deleted: 0, rev: 2 },
  habitLogs: { id: 'hl1', habitId: 'h1', date: '2026-10-01', completedAt: 1, deleted: 0, rev: 2 },
  trophies: { id: 'tr1', name: '旧奖杯', unlockedAt: 1, deleted: 0, rev: 2 },
  quickNotes: { id: 'qn1', content: '旧速记', convertedTo: 'todo', convertedAt: 1, convertedVia: 'dashboard', createdAt: 1, deleted: 0, rev: 2 },
}
const put = (table: string, value: Row): Write => ({ table, id: value.id, kind: 'put', value })

describe.each(Object.keys(historic))('%s 退役写边界', (table) => {
  const prev = historic[table]
  it('表仍保留在命令与镜像协议，历史资料可读与导出', () => {
    expect(BUSINESS_TABLES).toContain(table)
    expect(SYNC_TABLES).toContain(table)
  })
  it('新建、普通更新、伪造恢复和空白墓碑都拒绝', () => {
    expect(() => validateRetiredFeatureWrite(put(table, prev), undefined)).toThrow('FEATURE_RETIRED')
    expect(() => validateRetiredFeatureWrite(put(table, { ...prev, rev: 3 }), prev)).toThrow('FEATURE_RETIRED')
    expect(() => validateRetiredFeatureWrite(put(table, { ...prev, restoredAt: 123 }), prev)).toThrow('FEATURE_RETIRED')
    expect(() => validateRetiredFeatureWrite(put(table, { ...prev, deleted: 1 }), undefined)).toThrow('FEATURE_RETIRED')
  })
  it('只允许已有记录纯生命周期删除/恢复，并保留既有清理路径', () => {
    const deleted = { ...prev, deleted: 1, deletedAt: 10, trashSnapshot: { children: [] }, rev: 3 }
    expect(() => validateRetiredFeatureWrite(put(table, deleted), prev)).not.toThrow()
    const restored = { ...deleted, deleted: 0, deletedAt: undefined, trashSnapshot: undefined, restoredAt: 20, rev: 4 }
    expect(() => validateRetiredFeatureWrite(put(table, restored), deleted)).not.toThrow()
    expect(() => validateRetiredFeatureWrite({ table, id: prev.id, kind: 'delete' }, deleted)).not.toThrow()
    // 不信任调用方声明的操作名；恢复时也不能顺带改正文、日期、归属或解锁时刻。
    for (const [field, value] of Object.entries(prev)) {
      if (['id', 'deleted', 'rev'].includes(field)) continue
      const changed = { ...restored, [field]: typeof value === 'number' ? Number(value) + 1 : String(value) + '改' }
      expect(() => validateRetiredFeatureWrite(put(table, changed), deleted), field).toThrow('FEATURE_RETIRED')
    }
    expect(() => validateRetiredFeatureWrite(put(table, { id: prev.id, deleted: 1 }), prev)).toThrow('FEATURE_RETIRED')
  })
})

it('其它业务写入不受功能退役影响', () => {
  expect(() => validateRetiredFeatureWrite(put('todos', { id: 'td1', title: '仍可新建' }), undefined)).not.toThrow()
})

describe('联系人健康分退役写边界', () => {
  const intimacy = { level: 'I7', note: '历史屏蔽原因', updatedAt: 1 }
  const contact = { id: 'c1', name: '旧联系人', intimacy }
  const config = {
    id: LEGACY_CONTACT_PREFERENCES_ID,
    payload: { blacklist: { hideInTimeline: true }, algorithm: { enabled: true } },
  }

  it('拒绝新建、修改或清空旧档位和旧配置', () => {
    expect(() => validateRetiredFeatureWrite(put('customers', contact), undefined)).toThrow('FEATURE_RETIRED')
    for (const value of [{ ...intimacy, level: 'T1' }, null]) {
      expect(() => validateRetiredFeatureWrite(put('customers', { ...contact, intimacy: value }), contact)).toThrow('FEATURE_RETIRED')
    }
    expect(() => validateRetiredFeatureWrite(put('moduleConfigs', config), undefined)).toThrow('FEATURE_RETIRED')
    expect(() => validateRetiredFeatureWrite(put('moduleConfigs', { ...config, payload: {} }), config)).toThrow('FEATURE_RETIRED')
  })

  it('普通编辑、软删除和还原延续旧屏蔽，清理仍可进行', () => {
    const written = { id: contact.id, name: '改名', deleted: 0 }
    const deleted = { ...contact, deleted: 1 }
    const get = () => undefined
    expect(() => validateRetiredFeatureWrite(put('customers', { ...contact, name: written.name }), contact)).not.toThrow()
    for (const [value, previous] of [
      [written, contact],
      [{ ...written, deleted: 1 }, contact],
      [{ ...written, restoredAt: 123 }, deleted],
    ] as const) {
      const next = { ...value }
      expect(() => validateRetiredFeatureWrite(put('customers', next), previous)).not.toThrow()
      validateRecord('customers', next, previous, get)
      expect(next).toMatchObject({ name: written.name, intimacy })
    }
    expect(() => validateRetiredFeatureWrite({ table: 'customers', id: contact.id, kind: 'delete' }, deleted)).not.toThrow()
    const deletedConfig = { ...config, deleted: 1 }
    expect(() => validateRetiredFeatureWrite(put('moduleConfigs', deletedConfig), config)).not.toThrow()
    expect(() => validateRetiredFeatureWrite(put('moduleConfigs', { ...config, deleted: 0, restoredAt: 123 }), deletedConfig)).not.toThrow()
    expect(() => validateRetiredFeatureWrite({ table: 'moduleConfigs', id: config.id, kind: 'delete' }, deletedConfig)).not.toThrow()
    expect(() => validateRetiredFeatureWrite(put('moduleConfigs', { ...config, id: 'workspace.presentation' }), undefined)).not.toThrow()
  })
})
