import type { Plugin } from "../core/contracts";

// v2 额外合并连续的横向空白，保留换行和原始时间。
export const activate: Plugin = scope => {
  scope.onMeeting(({ title, startsAt }) => ({ title: title.trim().replace(/[ \t]+/g, " "), startsAt }));
};
