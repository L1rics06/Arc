import type { Plugin } from "../contracts";

/** 整理合成会议标题两端的空白，保留原始时间。 */
export const activate: Plugin = (scope) => {
  scope.onMeeting(({ title, startsAt }) => ({ title: title.trim(), startsAt }));
};
