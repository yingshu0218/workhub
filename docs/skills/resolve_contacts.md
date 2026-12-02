# `resolve_contacts`

> 域：`read` · 风险级：**low** · 读工具（只读，不产事件）

## 能力

在获授权的联系人范围内按姓名、别名或精确身份线索消解联系人

## 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `generation` | string | 否 | — |  |
| `cursor` | string | 否 | — |  |
| `limit` | number | 否 | — |  |
| `id` | string | 否 | — |  |
| `query` | string | 否 | — |  |
| `identity` | string | 否 | — |  |

## 参数使用说明

query 为用户提供的姓名或别名线索；identity 仅用于用户明确提供的手机号、邮箱或微信号，不要猜测。limit 当前最多返回 10 个候选。

## 请求上下文与权限

只读请求按当前凭据的授权范围执行。分页或分段续读沿用响应给出的 generation、revision、watermark、nextCursor 等原上下文；上下文失效时重新查询。 工具目录只描述可发现能力；服务端会按 Agent 凭据能力、部署白名单、数据世代和客户端身份逐请求授权。工具可见不代表调用获准。

## MCP 入参示例

### 按姓名查找（参数模板）

```json
{
  "query": "<用户提供的联系人姓名>",
  "limit": 10
}
```


## 副作用

只读；最多返回 10 个候选并说明是否唯一。

## 事件

本工具不产生领域事件。

## 幂等语义

纯读；候选范围按当前凭据的 crm:read 能力过滤。

## 实体引用规则

候选不唯一或返回 ambiguous 时必须询问用户，不得选择第一个候选。

## 典型说法

- 「按用户提供的姓名或别名查找联系人」

## 确认流程

只读查询可直接调用。

---
_本文件由 `scripts/gen-skills.mjs` 从 `src/agent/skillSource.ts`（agentOps zod schema）自动生成，请勿手改。_
