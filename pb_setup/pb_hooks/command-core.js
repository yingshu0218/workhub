"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/commands/core.ts
var core_exports = {};
__export(core_exports, {
  BUSINESS_TABLES: () => BUSINESS_TABLES,
  JSON_FIELDS_BY_TABLE: () => JSON_FIELDS_BY_TABLE,
  TABLE_DOMAIN: () => TABLE_DOMAIN,
  activityDeletionIdentities: () => activityDeletionIdentities,
  checkCommand: () => checkCommand,
  decodePbJson: () => decodePbJson,
  fail: () => fail,
  financeTotals: () => financeTotals,
  legacyActivityId: () => legacyActivityId,
  minorUnits: () => minorUnits,
  scopeFilter: () => scopeFilter,
  stable: () => stable,
  validateRecord: () => validateRecord,
  validateRetiredFeatureWrite: () => validateRetiredFeatureWrite,
  writePolicyDomain: () => writePolicyDomain
});
module.exports = __toCommonJS(core_exports);

// src/commands/retiredFeatures.ts
var RETIRED_FEATURE_MESSAGE = "FEATURE_RETIRED: \u4E60\u60EF\u6253\u5361\u4E0E\u6210\u5C31\u5956\u676F\u529F\u80FD\u5DF2\u4E0B\u7EBF\uFF1B\u5386\u53F2\u8BB0\u5F55\u4EC5\u4F9B\u8BFB\u53D6\u3001\u5BFC\u51FA\u6216\u56DE\u6536\u7AD9\u6062\u590D/\u6E05\u7406\u3002";
var LEGACY_CONTACT_PREFERENCES_ID = "crm.intimacy";
var RETIRED_CONTACT_HEALTH_MESSAGE = "FEATURE_RETIRED: \u8054\u7CFB\u4EBA\u5065\u5EB7\u5206\u5DF2\u4E0B\u7EBF\u3002\u65E7\u6863\u4F4D\u548C\u5C4F\u853D\u8BBE\u7F6E\u4F5C\u4E3A\u5386\u53F2\u4FDD\u7559\u3002";
function retiredFeatureWriteMessage(table, id) {
  if (table === "quickNotes") return "FEATURE_RETIRED: \u901F\u8BB0\u529F\u80FD\u5DF2\u4E0B\u7EBF\uFF1B\u5386\u53F2\u8BB0\u5F55\u4EC5\u4F9B\u8BFB\u53D6\u3001\u5BFC\u51FA\u6216\u56DE\u6536\u7AD9\u6062\u590D/\u6E05\u7406\u3002";
  if (["habits", "habitLogs", "trophies"].includes(table)) return RETIRED_FEATURE_MESSAGE;
  if (table === "moduleConfigs" && id === LEGACY_CONTACT_PREFERENCES_ID) return RETIRED_CONTACT_HEALTH_MESSAGE;
}

// src/commands/scope.ts
var SCOPE_FIELDS = {
  links: ["fromType", "fromId", "toType", "toId", "kind", "deleted"],
  activities: ["sourceTable", "sourceId", "sourceOperationId", "deleted", "category"],
  customers: ["localId", "name", "deleted"],
  projects: ["customerId", "name", "deleted"],
  todos: ["customerId", "projectId", "status", "deleted"],
  notes: ["projectId", "deleted"],
  projectMilestones: ["projectId", "deleted"],
  transactions: ["ledgerId", "type", "status", "deleted", "currency", "amountMinor"],
  interactions: ["customerId", "projectId", "deleted"],
  ledgers: ["localId", "name", "deleted"],
  todoLists: ["localId", "name", "deleted"],
  noteFolders: ["localId", "name", "deleted"],
  attachments: ["localId", "name", "mime", "deleted"],
  habits: ["localId", "deleted"],
  operation_effects: ["operationId", "tableName", "recordId", "action"],
  operations: ["owner", "clientId", "requestId", "status", "kind"]
};
function checkScope(table, scope) {
  const groups = [scope.where || {}, ...scope.anyOf || []];
  if (!SCOPE_FIELDS[table] || groups.length > 12 || !groups.some((g) => Object.keys(g).length)) fail("INVALID_SCOPE", table);
  for (const g of groups) for (const k of Object.keys(g)) {
    if (!SCOPE_FIELDS[table].includes(k) || !["number", "string"].includes(typeof g[k]) || String(g[k]).length > 240) fail("INVALID_SCOPE", table + "/" + k);
  }
}
function scopeFilter(table, scope) {
  var _a;
  checkScope(table, scope);
  const params = {};
  let i = 0;
  const group = (g) => Object.keys(g).map((k) => {
    const p = "s" + i++;
    params[p] = g[k];
    return k + " = {:" + p + "}";
  }).join(" && ") || 'id != ""';
  const base = "(" + group(scope.where || {}) + ")";
  return { filter: base + (((_a = scope.anyOf) == null ? void 0 : _a.length) ? " && (" + scope.anyOf.map((g) => "(" + group(g) + ")").join(" || ") + ")" : ""), params };
}

// src/commands/json.ts
function decodePbJson(value) {
  if (value == null) return null;
  if (Array.isArray(value) && !value.length) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch (e) {
      return value;
    }
  }
  if (Array.isArray(value) && value.length && value.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255)) {
    try {
      return JSON.parse(decodeURIComponent(value.map((n) => "%" + Number(n).toString(16).padStart(2, "0")).join("")));
    } catch (e) {
      return value;
    }
  }
  return value;
}

// src/sync/remoteNormalize.ts
var JSON_FIELDS_BY_TABLE = {
  agent_credentials: ["capabilities"],
  activities: ["tags", "trashSnapshot"],
  customers: ["tags", "relations", "intimacy", "aliases", "trashSnapshot"],
  transactions: ["tags", "customerIds", "todoIds", "projectIds", "trashSnapshot"],
  todos: ["tags", "trashSnapshot"],
  habits: ["trashSnapshot"],
  notes: ["tags", "backlinks", "mentions", "trashSnapshot"],
  noteFolders: ["trashSnapshot"],
  todoLists: ["trashSnapshot"],
  projects: ["trashSnapshot", "aliases"],
  customerGroups: ["includeTags", "excludeTags", "rules", "trashSnapshot"],
  moduleConfigs: ["payload", "trashSnapshot"],
  // 关联层：meta 是对象型 json（不进 JSON_ARRAY_FIELDS_BY_TABLE，只做一层反序列化）
  links: ["meta", "trashSnapshot"],
  operations: ["result", "plan"],
  operation_effects: ["before", "after"],
  // ⚠️ 旧关联键（transactions 数组 / notes mentions,backlinks / customers relations）的登记
  // 刻意保留：服务端列永不删除（PATCH 不带键就不清列，老客户端还在写），pull 侧要先
  // 反序列化才能派生成 link、再剥键（mergeRemote 的 MIGRATED_LINK_TABLES 流程）。
  // 删登记 = 派生拿到 JSON 字符串解析不出 = 新设备拉到的旧关联凭空丢失。
  workspaces: ["trashSnapshot"],
  interactions: ["trashSnapshot"],
  ledgers: ["trashSnapshot"],
  quickNotes: ["trashSnapshot"],
  habitLogs: ["trashSnapshot"],
  trophies: ["trashSnapshot"],
  attachments: ["trashSnapshot"],
  projectMilestones: ["trashSnapshot"]
};

// src/commands/activityIdentity.ts
function legacyActivityId(sourceId, hash) {
  return "act-" + hash("interactions/" + sourceId).slice(0, 32);
}
function activityDeletionIdentities(id, sourceId, hash) {
  const sources = [.../* @__PURE__ */ new Set([id, ...sourceId ? [sourceId] : []])];
  return [{ table: "activities", id }, ...sources.flatMap((source) => [{ table: "interactions", id: source }, { table: "activities", id: legacyActivityId(source, hash) }])];
}

// src/commands/core.ts
var BUSINESS_TABLES = [
  "workspaces",
  "customers",
  "interactions",
  "ledgers",
  "transactions",
  "todos",
  "todoLists",
  "notes",
  "noteFolders",
  "quickNotes",
  "projects",
  "projectMilestones",
  "habits",
  "habitLogs",
  "trophies",
  "attachments",
  "moduleConfigs",
  "customerGroups",
  "links",
  "activities"
];
var TABLE_DOMAIN = {
  activities: "activity",
  interactions: "activity",
  customers: "crm",
  projects: "project",
  projectMilestones: "project",
  todos: "todo",
  todoLists: "todo",
  transactions: "fin",
  ledgers: "fin",
  notes: "note",
  noteFolders: "note",
  attachments: "attachment",
  links: "link",
  habits: "habit",
  habitLogs: "habit",
  operations: "operation",
  operation_effects: "operation"
};
function writePolicyDomain(domain) {
  return domain === "activity" || domain === "operation" ? "read" : domain;
}
function stable(value) {
  if (value === void 0 || value === null) return "null";
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (typeof value === "object") return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + stable(value[k])).join(",") + "}";
  return JSON.stringify(value);
}
function fail(code, detail) {
  throw new Error(code + ": " + detail);
}
function minorUnits(value) {
  const text = String(value);
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return fail("MONEY_PRECISION", "\u91D1\u989D\u987B\u4E3A\u6700\u591A\u4E24\u4F4D\u5C0F\u6570\uFF0C\u4E0D\u80FD\u9759\u9ED8\u820D\u5165\uFF1A" + text);
  const negative = text[0] === "-";
  const parts = (negative ? text.slice(1) : text).split(".");
  const cents = Number(parts[0]) * 100 + Number(((parts[1] || "") + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) return fail("MONEY_RANGE", "\u91D1\u989D\u8D85\u51FA\u5B89\u5168\u6574\u6570\u8303\u56F4");
  return negative ? -cents : cents;
}
function checkCommand(c) {
  if (!c || c.protocol !== 1) fail("UPGRADE_REQUIRED", "\u8BF7\u5347\u7EA7\u5230\u547D\u4EE4\u534F\u8BAE 1");
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(c.requestId || "")) fail("INVALID_REQUEST_ID", "\u9700\u8981\u7A33\u5B9A\u8BF7\u6C42\u6807\u8BC6");
  if (!c.generation) fail("GENERATION_REQUIRED", "\u5148\u83B7\u53D6\u6570\u636E\u4E16\u4EE3");
  if (!Array.isArray(c.reads) || !Array.isArray(c.scans) || !Array.isArray(c.writes) || c.writes.length > 500 || c.reads.length > 2e4 || c.scans.length > 500 || c.scans.filter((s) => !s.scope).length > 24 || c.scans.reduce((n, s) => {
    var _a;
    return n + (((_a = s.versions) == null ? void 0 : _a.length) || 0);
  }, 0) > 2e4) fail("LIMIT_EXCEEDED", "\u547D\u4EE4\u89C4\u6A21\u8D85\u9650");
  const seen = {};
  for (const w of c.writes) {
    if (!BUSINESS_TABLES.includes(w.table) || !w.id || w.id.length > 240 || !["put", "delete"].includes(w.kind)) fail("INVALID_WRITE", "\u96C6\u5408\u3001\u6807\u8BC6\u6216\u52A8\u4F5C\u975E\u6CD5");
    const key = w.table + "/" + w.id;
    if (seen[key]) fail("INVALID_WRITE", "\u91CD\u590D\u76EE\u6807\uFF1A" + key);
    seen[key] = true;
    if (!c.reads.some((r) => r.table === w.table && r.id === w.id)) fail("VERSION_REQUIRED", key);
    if (w.kind === "put" && (!w.value || w.value.id !== w.id)) fail("INVALID_WRITE", key);
  }
  for (const r of c.reads) if (!BUSINESS_TABLES.includes(r.table)) fail("INVALID_READ", r.table);
  for (const s of c.scans) if (!BUSINESS_TABLES.includes(s.table) || !Array.isArray(s.versions) || s.versions.length > 2e4) fail("INVALID_SCAN", s.table);
}
function validateRetiredFeatureWrite(write, prev) {
  const next = write.value;
  if (write.table === "customers" && write.kind === "put" && (next == null ? void 0 : next.intimacy) !== void 0 && stable(next.intimacy) !== stable(prev == null ? void 0 : prev.intimacy)) {
    throw new Error(RETIRED_CONTACT_HEALTH_MESSAGE);
  }
  const message = retiredFeatureWriteMessage(write.table, write.id);
  if (!message) return;
  if (write.kind === "delete" && prev) return;
  if (!prev || !next) throw new Error(message);
  const deleting = !prev.deleted && next.deleted === 1;
  const restoring = prev.deleted === 1 && next.deleted === 0 && Number(next.restoredAt) > 0;
  if (!deleting && !restoring) throw new Error(message);
  const lifecycle = /* @__PURE__ */ new Set(["rev", "updatedAt", "deleted", "deletedAt", "restoredAt", "trashSnapshot", "tombstonePushed", "synced"]);
  for (const field of /* @__PURE__ */ new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (!lifecycle.has(field) && stable(prev[field]) !== stable(next[field])) throw new Error(message);
  }
}
function validateRecord(table, next, prev, get) {
  if ((prev == null ? void 0 : prev.deleted) && !next.deleted && !next.restoredAt) fail("DELETED", "\u8BF7\u4ECE\u56DE\u6536\u7AD9\u663E\u5F0F\u6062\u590D\uFF1A" + next.id);
  if (table === "customers" && next.intimacy === void 0 && (prev == null ? void 0 : prev.intimacy) !== void 0) next.intimacy = prev.intimacy;
  if (next.deleted) return;
  const requireRef = (target, value) => {
    if (value === void 0 || value === null || value === "") return;
    if (typeof value !== "string") fail("INVALID_REFERENCE", target);
    const ref = get(target, value);
    if (!ref || ref.deleted) fail("REFERENCE_NOT_FOUND", target + "/" + String(value));
  };
  const refs = {
    transactions: { ledgerId: "ledgers" },
    interactions: { customerId: "customers", projectId: "projects" },
    todos: { customerId: "customers", projectId: "projects" },
    projects: { customerId: "customers" },
    projectMilestones: { projectId: "projects" },
    habitLogs: { habitId: "habits" }
  };
  for (const field of Object.keys(refs[table] || {})) requireRef(refs[table][field], next[field]);
  if (table === "links") {
    for (const side of ["from", "to"]) {
      const target = String(next[side + "Type"] || "");
      if (!BUSINESS_TABLES.includes(target)) fail("INVALID_REFERENCE", target);
      if (!next[side + "Id"]) fail("INVALID_REFERENCE", side);
      requireRef(target, next[side + "Id"]);
    }
  }
  if (table === "transactions") {
    if (!next.ledgerId || !["income", "expense"].includes(String(next.type)) || !String(next.summary || "").trim()) fail("INVALID_TRANSACTION", next.id);
    const cents = minorUnits(next.amount);
    if (cents <= 0) fail("INVALID_TRANSACTION", "\u91D1\u989D\u987B\u4E3A\u6B63\u6570");
    if (next.amountMinor !== void 0 && next.amountMinor !== cents) fail("MONEY_MISMATCH", next.id);
    const ledger = get("ledgers", String(next.ledgerId));
    const currency = String((prev == null ? void 0 : prev.currency) || next.currency || ledger.currency);
    if (!["CNY", "USD", "EUR"].includes(currency) || currency !== ledger.currency || (prev == null ? void 0 : prev.currency) && next.currency && prev.currency !== next.currency) fail("CURRENCY_CONFLICT", "\u8BF7\u663E\u5F0F\u8FC1\u79FB\u5E01\u79CD\u6216\u9009\u62E9\u540C\u5E01\u79CD\u8D26\u672C");
    next.amountMinor = cents;
    next.currency = currency;
  }
  if (table === "ledgers") {
    if (!["CNY", "USD", "EUR"].includes(String(next.currency))) fail("INVALID_CURRENCY", next.id);
    next.openingBalanceMinor = minorUnits(next.openingBalance || 0);
  }
  if (table === "todos" && !String(next.title || "").trim()) fail("INVALID_TODO", next.id);
  if (table === "customers" && !String(next.name || "").trim()) fail("INVALID_CUSTOMER", next.id);
  if (table === "interactions" && (!next.customerId && !next.projectId || !String(next.content || "").trim())) fail("INVALID_INTERACTION", next.id);
  if (table === "activities") {
    if (!String(next.title || "").trim() || !Number.isFinite(next.occurredAt) || !["date", "minute", "range"].includes(String(next.timePrecision)) || !String(next.timeZone || "")) fail("INVALID_ACTIVITY", next.id);
    if (next.occurredUntil && Number(next.occurredUntil) < Number(next.occurredAt)) fail("INVALID_TIME_RANGE", next.id);
    if (next.timePrecision === "range" && !Number.isFinite(next.occurredUntil)) fail("INVALID_TIME_RANGE", "\u8303\u56F4\u5FC5\u987B\u5305\u542B\u7ED3\u675F\u65F6\u95F4");
  }
}
function financeTotals(rows) {
  var _a;
  const out = {};
  const seen = {};
  for (const r of rows) {
    if (r.deleted || seen[r.id]) continue;
    seen[r.id] = true;
    const currency = String(r.currency || "");
    if (!["CNY", "USD", "EUR"].includes(currency)) fail("CURRENCY_REQUIRED", r.id);
    const amount = (_a = r.amountMinor) != null ? _a : minorUnits(r.amount);
    if (!Number.isSafeInteger(amount)) fail("MONEY_PRECISION", r.id);
    const group = out[currency] || (out[currency] = { incomeMinor: 0, expenseMinor: 0, count: 0 });
    if (r.type === "income") group.incomeMinor += Number(amount);
    else if (r.type === "expense") group.expenseMinor += Number(amount);
    if (!Number.isSafeInteger(group.incomeMinor) || !Number.isSafeInteger(group.expenseMinor)) fail("MONEY_RANGE", "\u6C47\u603B\u8D85\u51FA\u5B89\u5168\u6574\u6570\u8303\u56F4\uFF1A" + currency);
    group.count++;
  }
  return out;
}
