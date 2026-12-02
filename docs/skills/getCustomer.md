# `getCustomer`

> 域：`read` · 风险级：**low** · 读工具（只读，不产事件）

## 能力

读取单个客户档案摘要

## 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `id` | string | 是 | — |  |


## 副作用

只读。返回基本档案 + intimacy 摘要 + relationCount（不含 relations 全量与附件）。

## 事件

本工具不产生领域事件。

## 幂等语义

纯读，天然幂等。

## 实体引用规则

使用 resolve_contacts 或 resolveEntity 返回的 id；需 crm:read 与 link:read。

## 典型说法

- 「看一下王五的档案」

## 确认流程

只读查询可直接调用。

---
_本文件由 `scripts/gen-skills.mjs` 从 `src/agent/skillSource.ts`（agentOps zod schema）自动生成，请勿手改。_
