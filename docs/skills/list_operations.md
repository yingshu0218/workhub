# `list_operations`

> 域：`read` · 风险级：**low** · 读工具（只读，不产事件）

## 能力

列出当前凭据可见的个人助手操作与状态

## 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `generation` | string | 否 | — |  |
| `cursor` | string | 否 | — |  |
| `limit` | number | 否 | — |  |
| `status` | enum(awaiting_confirmation / committed / cancelled / expired) | 否 | — |  |

## 参数使用说明

可按 status 过滤 awaiting_confirmation、committed、cancelled、expired。状态过滤作用于当前凭据可见范围；不要把结果当作工作区完整操作清单。

## 请求上下文与权限

只读请求按当前凭据的授权范围执行。分页或分段续读沿用响应给出的 generation、revision、watermark、nextCursor 等原上下文；上下文失效时重新查询。 工具目录只描述可发现能力；服务端会按 Agent 凭据能力、部署白名单、数据世代和客户端身份逐请求授权。工具可见不代表调用获准。

## MCP 入参示例

### 查当前客户端待确认操作

```json
{
  "status": "awaiting_confirmation",
  "limit": 20
}
```


## 副作用

只读；最多 50 条/页，返回当前凭据可见范围。

## 事件

本工具不产生领域事件。

## 幂等语义

纯读；最多 50 条/页，下一页使用 nextCursor。

## 实体引用规则

Agent 只见当前客户端操作；拥有者可查看工作区操作。响应中的 canCancel 只对发起该待确认操作的同一客户端为 true。不可见不代表数据不存在。

## 典型说法

- 「查看当前客户端尚未确认的操作」
- 「查看当前凭据可见的近期操作」

## 确认流程

只读查询可直接调用。

---
_本文件由 `scripts/gen-skills.mjs` 从 `src/agent/skillSource.ts`（agentOps zod schema）自动生成，请勿手改。_
