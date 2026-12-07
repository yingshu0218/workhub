/**
 * 当前工作区常量 —— 从 db.ts 提出（agentOps 服务端化 P1）
 *
 * 为什么单独成文件：`DEFAULT_WORKSPACE_ID` 此前住在 db.ts，而 `newId()`（repositories）
 * 依赖它——执行链里任何模块 import db.ts 都会把整份 Dexie schema 拖进服务端 bundle。
 * 常量本体零依赖，提出后服务端可只 import 本文件；db.ts 保留 re-export 不破坏既有引用。
 *
 * 本期单工作区：Personal（种子写入 ws-main）。
 */
export const DEFAULT_WORKSPACE_ID = 'ws-main'

/**
 * 工作空间名的兜底值（2026-11-18）。
 *
 * 名字的唯一真源是服务端 `workspaces` 集合的 `ws-main` 记录（首启时由用户自己起，
 * 见 `scripts/setupRoutes.mjs` 与 `pb_setup/pb_hooks/commands.js#initialize`）。
 * 这个常量只在**读不到记录**时兜底：老实例升级后 `workspaces` 表还是空的，
 * 或者客户端首轮拉取尚未回填 —— 那种情况下不能让侧栏副标题空着。
 *
 * ⚠️ 与 `scripts/setupRoutes.mjs` 的同名常量必须同值，由
 * `scripts/__tests__/setupRoutes.test.mjs` 的漂移断言盯住。
 */
export const DEFAULT_WORKSPACE_NAME = '个人空间'

/** 工作空间名长度上限：与 `scripts/setupRoutes.mjs#WORKSPACE_NAME_MAX` 同值 */
export const WORKSPACE_NAME_MAX = 40

/** 单工作区形态下的角色（种子与首启都用它） */
export const DEFAULT_WORKSPACE_ROLE = 'Personal'
