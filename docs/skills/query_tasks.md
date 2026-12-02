# `query_tasks`

> 域：`read` · 风险级：**low** · 读工具（只读，不产事件）

## 能力

查询授权范围内的待办、截止情况和关联上下文

## 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `generation` | string | 否 | — |  |
| `cursor` | string | 否 | — |  |
| `limit` | number | 否 | — |  |
| `contactId` | string | 否 | — |  |
| `topicId` | string | 否 | — |  |
| `q` | string | 否 | — |  |
| `customerId` | string | 否 | — |  |
| `projectId` | string | 否 | — |  |
| `status` | enum(todo / done / voided / all) | 否 | — |  |
| `priority` | enum(high / mid / low / none / P1 / P2 / P3) | 否 | — |  |
| `due` | enum(undated / today / overdue / all) | 否 | — |  |
| `undatedLast` | boolean | 否 | — |  |
| `timeZone` | enum(Asia/Shanghai / UTC) | 否 | — |  |
| `referenceAt` | number | 否 | — |  |

## 参数使用说明

默认列出未完成待办。status 取 todo/done/voided/all，旧列表未给状态时迁移为 all。priority 支持 high/mid/low/none 和 P1/P2/P3，结果附 priorityLabel 与标签。customerId/projectId 精确匹配记录字段，contactId/topicId 同时匹配关联边。due 取 undated/today/overdue/all，日界按 Asia/Shanghai（默认）或 UTC。支持 q、limit 与 nextCursor。传 undatedLast:true 可将无截止日期的待办排到最后。

## 请求上下文与权限

只读请求按当前凭据的授权范围执行。分页或分段续读沿用响应给出的 generation、revision、watermark、nextCursor 等原上下文；上下文失效时重新查询。 工具目录只描述可发现能力；服务端会按 Agent 凭据能力、部署白名单、数据世代和客户端身份逐请求授权。工具可见不代表调用获准。

## MCP 入参示例

### 查该客户各状态的高优先级待办

```json
{
  "customerId": "<已核实的客户ID>",
  "status": "all",
  "priority": "high",
  "limit": 50,
  "undatedLast": true
}
```

### 查询今天到期的待办（参数模板）

```json
{
  "status": "todo",
  "due": "today",
  "limit": 20,
  "timeZone": "Asia/Shanghai"
}
```

### 查询已作废待办（参数模板）

```json
{
  "status": "voided",
  "due": "all",
  "limit": 20,
  "timeZone": "UTC"
}
```


## 副作用

只读；每页最多 50 项，返回总匹配数和继续游标。

## 事件

本工具不产生领域事件。

## 幂等语义

纯读；cursor 绑定相同筛选、客户端、世代与数据水位。

## 实体引用规则

contactId/topicId 使用当前凭据获授权查询返回的联系人/事项 ID；筛选不扩大读取能力，也不代表全部待办。

## 典型说法

- 「查询授权范围内今天到期的待办」
- 「按关键词搜索授权范围内的未完成任务」

## 确认流程

只读查询可直接调用。

---
_本文件由 `scripts/gen-skills.mjs` 从 `src/agent/skillSource.ts`（agentOps zod schema）自动生成，请勿手改。_
