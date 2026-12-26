import { isId, type Meeting, type Proposal } from "../contracts";

export type Draft = Readonly<Meeting & { project: string }>;

export function snapshot(meeting: Meeting): Meeting {
  const { id, revision, title, startsAt } = meeting;
  if (!isId(id) || !Number.isSafeInteger(revision) || revision < 1 ||
      typeof title !== "string" || !title.trim() || title.length > 256 ||
      typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt)) ||
      !/(Z|[+-]\d\d:\d\d)$/.test(startsAt)) throw Error("invalid meeting");
  return Object.freeze({ id, revision, title, startsAt });
}

// 草稿属于宿主，同一项目、来源、版本只接受一个结果。仅在当前会话保存。
export class Drafts {
  private latest = new Map<string, Meeting>();
  private items = new Map<string, Draft>();

  accept(project: string, input: Meeting) {
    const key = project + "/" + input.id;
    const previous = this.latest.get(key);
    if (previous && previous.revision > input.revision) return false;
    if (previous?.revision === input.revision) {
      if (previous.title !== input.title || previous.startsAt !== input.startsAt)
        throw Error("revision conflict");
      return this.items.get(key)?.revision !== input.revision;
    }
    this.latest.set(key, input);
    return true;
  }

  commit(project: string, input: Meeting, proposal: Proposal) {
    const key = project + "/" + input.id;
    if (this.latest.get(key)?.revision !== input.revision ||
        this.items.get(key)?.revision === input.revision) return false;
    this.items.set(key, Object.freeze({ ...input, ...proposal, project }));
    return true;
  }

  list(project: string) {
    return [...this.items.values()].filter(item => item.project === project);
  }
}
