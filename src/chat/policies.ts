import type { ChatMessage } from "./contracts";

// 本地规则刻意保守：宁可漏判交给模型，也不把闲聊误判成截图请求。
// 否定、过去式和带上下文的追问都留给模型决定，避免回车就直接截屏。
const negative =
  /(?:不用|不要|别|无需|先不|暂不|不想|懒得|关掉|关闭|取消|停止|暂停|退出)[^，。？！?!]{0,6}(?:截图|截个图|截屏|抓屏|拍屏|看)/;
const pastTense = /截了|截过|截图了|截图过|已经截|发给我|发给你|发到|发过去/;
// 「截图在哪里」和「帮我找截图」里的截图是名词。只有动作开头或明确的指令前缀才走本地提议。
const captureAction =
  /^(?:请问|请|麻烦|能不能|可以|可不可以|能|你|帮我|给我|先|再|现在|直接|一下|来一张|来个|[，,\s])*(?:截(?:图|个图|张图|一张图|屏)|抓屏|拍屏)(?=$|[，。？！?!~\s]|一下|一张|看看?|分析|识别|解释|告诉|然后|并|帮我|给我|吧|吗|当前|这个|这是什么)/;
const screenLook = /(?:看看|看一下|看一眼|瞅一?眼|瞧一?眼)(?:我|咱|当前|现在的?)?(?:的)?屏幕/;

// 「截图」出现在谈论对象而非请求里：讨论截图工具的文章、询问截图方法、
// 提到屏幕录像等。这些输入交给模型结合上下文理解，本地一律不提议。
const topicMention =
  /(?:讲|谈|聊|说|写|研究|介绍|关于|教你|教我)[^，。？！?!]{0,6}截(?:图|个图|屏)|截(?:图|屏)(?:工具|软件|功能|教程|技巧|文章|记录|历史|键|快捷键|文件夹|路径|设置)|屏幕(?:录像|录制|保护)/;
const howTo = /(?:怎么|怎样|如何|为什么|为啥|为何|能不能教)[^，。？！?!]{0,8}截(?:图|个图|屏)/;

// 指代性提问只接受寥寥几种独立问句，且必须是不带任何前文的首问，
// 否则「这是什么」很可能在追问上一轮文字，应由模型结合上下文回答。
const deictic = [
  /^(?:这|那)(?:个是?|是)(?:什么|啥)(?:东西|软件|程序|游戏|应用|界面|页面|内容|窗口|弹窗|图标|报错|错误)?[？?！!。.\s~]*$/,
  /^看看?(?:一下)?(?:这|那)(?:个)?(?:是什么|是啥)[？?！!]*$/,
];

/**
 * 判断当前用户回合是否可以直接提议一次屏幕截图。
 * 调用条件：屏幕能力已启用、模型支持图片且本轮未附截图。
 * 返回 true 时调用方应提议 screen.once，不再消耗模型调用。
 */
export function shouldProposeScreen(text: string, messages: readonly ChatMessage[]): boolean {
  const question = text.trim();
  if (!question) {
    return false;
  }
  if (negative.test(question)) {
    return false;
  }

  // 仅凭句子短无法区分动作和话题，方法、历史与讨论性提及仍交给模型。
  const explicit =
    (captureAction.test(question) || screenLook.test(question)) &&
    !pastTense.test(question) &&
    !topicMention.test(question) &&
    !howTo.test(question);
  if (explicit) {
    return true;
  }

  // 首问必须是会话里的第一条消息；只要存在前文，即使是 Arc 先开口，
  // 指代问句也更可能指向上一轮内容而不是屏幕，交给模型更稳妥。
  const standalone = messages.length === 1;
  if (standalone && deictic.some((pattern) => pattern.test(question))) {
    return true;
  }
  return false;
}
