import { isId, type Manifest, type Permission } from "../contracts";

const allowed = new Set<string>(["meeting.read", "draft.propose"]);

function validPermissions(value: unknown): value is Permission[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    new Set(value).size === value.length &&
    value.every((p) => typeof p === "string" && allowed.has(p))
  );
}

/** 解析纯数据清单，任一条记录不合法时拒绝整批注册。 */
export function discover(json: string): readonly Manifest[] {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) {
    throw Error("invalid catalog");
  }

  const ids = new Set<string>();
  const result: Manifest[] = [];

  for (const item of data) {
    // 严格限定字段，阻止清单指定宿主之外的执行路径。
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).sort().join(",") !== "id,intent,permissions,version"
    ) {
      throw Error("invalid fields");
    }

    const { id, version, intent, permissions } = item;
    if (
      !isId(id) ||
      !isId(intent) ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      !validPermissions(permissions)
    ) {
      throw Error("invalid manifest");
    }

    if (ids.has(id)) {
      throw Error("duplicate capability");
    }

    ids.add(id);
    result.push(
      Object.freeze({ id, version, intent, permissions: Object.freeze([...permissions]) }),
    );
  }

  return Object.freeze(result);
}
