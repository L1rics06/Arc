import { isId, type Manifest, type Plan, type Request } from "./contracts";

// Phase 1 只接受结构化意图。选择能力不授予执行权限。
export function plan(request: Request, catalog: readonly (Manifest & { readonly epoch?: number })[]): Plan {
  const { taskId, project, intent } = request;
  if (![taskId, project, intent].every(isId)) throw Error("invalid request");
  const matches = catalog.filter(m => m.intent === intent);
  const first = matches[0];
  if (!first) throw Error("unknown intent");
  if (matches.length > 1) throw Error("ambiguous intent");
  return Object.freeze({ taskId, project, intent, capability: first.id, version: first.version, epoch: first.epoch ?? 0 });
}
