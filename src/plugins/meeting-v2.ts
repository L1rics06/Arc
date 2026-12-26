import type { Plugin } from "../contracts";

/** 在 v1 基础上合并连续的空格和制表符，保留换行与原始时间。 */
export const activate: Plugin = (scope) => {
  scope.onMeeting(({ title, startsAt }) => ({
    title: title.trim().replace(/[ \t]+/g, " "),
    startsAt,
  }));
};
