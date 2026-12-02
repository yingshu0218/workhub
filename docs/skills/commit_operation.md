# `commit_operation`

> 域：`read` · 风险级：**high** · 写工具

## 能力

原子提交用户已确认的个人计划，返回持久回执

## 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `requestId` | string | 是 | — |  |
| `generation` | string | 是 | — |  |
| `previewId` | string | 是 | — |  |
| `confirmToken` | string | 否 | — | 首次提交须携有效票据。无票时只可核对原已提交回执。 |

## 参数使用说明

先按预览的 risk 向用户说明 changes 和影响。永久清理须明确说明不可恢复。取得确认后，原样转交 confirmHint.args 给 confirm_preview，再把 confirmToken 放进原提交入参。

## 请求上下文与权限

使用原 requestId、generation 和 previewId。新提交携 confirm_preview 签发的 confirmToken；无有效票据时只核对原预览的有界提交回执。 工具目录只描述可发现能力；服务端会按 Agent 凭据能力、部署白名单、数据世代和客户端身份逐请求授权。工具可见不代表调用获准。

## MCP 入参示例

### 提交已确认计划（参数模板）

```json
{
  "requestId": "agent_capture_example_01",
  "generation": "<原预览generation>",
  "previewId": "<原预览previewId>",
  "confirmToken": "<confirm_preview返回的一次性token>"
}
```


## 副作用

按同一份预览计划应用新增、修正、撤销、合并、删除或永久清理。

## 事件

本工具不产生领域事件。

## 幂等语义

幂等重试沿用客户端、requestId、generation 和 previewId。无有效票据时只核对本客户端的原预览是否已提交，返回有界回执。独立的操作历史查询继续要求 operation:read。

## 实体引用规则

previewId 及计划指纹由原预览返回。预览的 risk 决定本次需要向用户确认的具体影响。

## 典型说法

- 「用户核对并确认计划后提交」

## 确认流程

工具风险按最高级标注。本次确认以对应 `preview_*` 返回的 risk 为准。用户确认具体计划后，按 `confirmHint.args` 调用 `confirm_preview`，携原 requestId、generation、previewId 和一次性 confirmToken 提交。

---
_本文件由 `scripts/gen-skills.mjs` 从 `src/agent/skillSource.ts`（agentOps zod schema）自动生成，请勿手改。_
