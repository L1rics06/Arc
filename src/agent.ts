import { isId, type Manifest, type Plan, type Request } from "./contracts";

/** 从只读清单中选择唯一匹配的能力。计划描述选择结果，执行前仍需授权。 */
export function plan(
  request: Request,
  catalog: readonly (Manifest & { readonly epoch?: number })[],
): Plan {
  const { taskId, project, intent } = request;
  if (![taskId, project, intent].every(isId)) {
    throw Error("invalid request");
  }

  const matches = catalog.filter((m) => m.intent === intent);
  const first = matches[0];
  if (!first) {
    throw Error("unknown intent");
  }
  if (matches.length > 1) {
    throw Error("ambiguous intent");
  }

  return Object.freeze({
    taskId,
    project,
    intent,
    capability: first.id,
    version: first.version,
    epoch: first.epoch ?? 0,
  });
}
