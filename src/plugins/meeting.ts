import type { Plugin } from "../core/contracts";

// 只整理已经结构化的合成会议，日期解析和真实日程提交不在此能力中。
export const activate: Plugin = scope => {
  scope.onMeeting(({ title, startsAt }) => ({ title: title.trim(), startsAt }));
};
