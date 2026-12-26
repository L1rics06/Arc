import { isId, type Meeting, type Proposal } from "../contracts";

export type Draft = Readonly<Meeting & { project: string }>;

/** 校验带时区的会议时间并冻结输入，确保异步处理期间来源内容不变。 */
export function snapshot(meeting: Meeting): Meeting {
  const { id, revision, title, startsAt } = meeting;

  if (
    !isId(id) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 256 ||
    typeof startsAt !== "string" ||
    !Number.isFinite(Date.parse(startsAt)) ||
    !/(Z|[+-]\d\d:\d\d)$/.test(startsAt)
  ) {
    throw Error("invalid meeting");
  }

  return Object.freeze({ id, revision, title, startsAt });
}

/** 草稿归当前宿主会话所有，插件卸载后仍可读取。 */
export class Drafts {
  private latest = new Map<string, Meeting>();
  private items = new Map<string, Draft>();

  /** 记录最新修订。同一修订的内容必须一致，未提交过的消息允许重放。 */
  accept(project: string, input: Meeting) {
    const key = project + "/" + input.id;
    const previous = this.latest.get(key);

    if (previous && previous.revision > input.revision) {
      return false;
    }

    if (previous?.revision === input.revision) {
      if (previous.title !== input.title || previous.startsAt !== input.startsAt) {
        throw Error("revision conflict");
      }

      return this.items.get(key)?.revision !== input.revision;
    }

    this.latest.set(key, input);
    return true;
  }

  /** 回调可能乱序完成。只提交最新修订，并保留同一修订的首次成功结果。 */
  commit(project: string, input: Meeting, proposal: Proposal) {
    const key = project + "/" + input.id;

    if (
      this.latest.get(key)?.revision !== input.revision ||
      this.items.get(key)?.revision === input.revision
    ) {
      return false;
    }

    this.items.set(key, Object.freeze({ ...input, ...proposal, project }));
    return true;
  }

  list(project: string) {
    return [...this.items.values()].filter((item) => item.project === project);
  }
}
