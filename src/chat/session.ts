import { answer } from "./agent";
import { ChatError, type ChatMessage, type Model, type SessionView } from "./contracts";

export const maxInput = 8000;
const lifetime = 5 * 60_000;

/** 面板销毁只解绑订阅。会话、在途请求和已确认上下文由进程持有。 */
export function createSession(model: Model | undefined, now = Date.now) {
  const listeners = new Set<(view: SessionView) => void>();
  const state: SessionView = {
    sequence: 0,
    history: [],
    draft: "",
    background: true,
    target: model?.target ?? "尚未配置模型",
    status: "",
  };

  let nextId = 0;
  let controller: AbortController | undefined;
  let imageExpires = 0;
  let previewExpires = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function snapshot(): SessionView {
    return { ...state, running: state.running && { ...state.running } };
  }

  function publish(status: string) {
    state.status = status;
    state.sequence++;
    for (const listener of listeners) {
      listener(snapshot());
    }
  }

  function observe(listener: (view: SessionView) => void) {
    listeners.add(listener);
    listener(snapshot());
    return () => listeners.delete(listener);
  }

  function releaseImage() {
    clearTimeout(timeout);
    state.image = undefined;
    imageExpires = 0;
  }

  /** 只有宿主截图完成后可以附加图片。过期或移除时废止待确认的快照。 */
  function attach(image?: string) {
    if (state.running) {
      return;
    }

    releaseImage();
    state.preview = undefined;
    if (image) {
      state.image = image;
      imageExpires = now() + lifetime;
      timeout = setTimeout(() => {
        releaseImage();
        state.preview = undefined;
        publish("截图已过期，请重新框选。");
      }, lifetime);
      timeout.unref();
    }
    publish(image ? "仅本轮使用截图，5 分钟内有效。" : "");
  }

  function edit(text: string) {
    if (state.running || text.length > maxInput || text === state.draft) {
      return;
    }
    state.draft = text;
    if (state.preview) {
      state.preview = undefined;
      publish("内容已修改，请重新核对。");
    }
  }

  /** 发送和手动查看范围共用校验。历史只含文字，图片只能来自当前宿主选区。 */
  function prepare(text: string, includeHistory: boolean) {
    if (state.running || state.preview || text.length > maxInput) {
      return;
    }
    edit(text);
    if (!model) {
      publish("模型尚未就绪，请检查 DeepSeek、GLM 或独立配置。");
      return;
    }
    if (state.image && model.textOnly) {
      publish("当前模型只接收文字，请移除选区或使用 deepseek-flash。");
      return;
    }
    if (state.image && imageExpires <= now()) {
      releaseImage();
      publish("截图已过期，请重新框选。");
      return;
    }

    const question = text.trim() || (state.image ? "请解释这张截图。" : "");
    if (!question) {
      publish("请输入问题或框选截图。");
      return;
    }

    const input: ChatMessage = Object.freeze({ role: "user", text: question, image: state.image });
    const messages = Object.freeze(includeHistory ? [...state.history, input] : [input]);
    return Object.freeze({ id: ++nextId, messages });
  }

  /** 回车只授权这一轮模型问答，不能触发工具。过期页面和连击不能重复提交。 */
  async function send(text: string, sequence: number) {
    if (sequence !== state.sequence) {
      return;
    }
    const turn = prepare(text, true);
    if (turn) {
      await start(turn);
    }
  }

  /** 用户主动查看发送范围时才展示预览，允许本次排除文字历史。 */
  function submit(text: string, includeHistory = true) {
    const turn = prepare(text, includeHistory);
    if (!turn) {
      return;
    }
    previewExpires = now() + lifetime;
    state.preview = turn;
    publish("等待确认");
    return state.preview.id;
  }

  /** 本轮删减历史时重新冻结预览。换回旧选择也不能复用之前的确认。 */
  function revise(id: number, includeHistory: boolean) {
    if (state.preview?.id !== id) {
      return;
    }
    state.preview = undefined;
    return submit(state.draft, includeHistory);
  }

  /** 在第一个异步调用前消费预览，重复确认、过期确认和旧窗口回调均不能再次发送。 */
  async function decide(id: number, confirm: boolean) {
    const preview = state.preview;
    if (!preview || preview.id !== id || !model) {
      return;
    }

    state.preview = undefined;
    if (!confirm) {
      publish("");
      return;
    }
    if (now() >= previewExpires || (state.image && now() >= imageExpires)) {
      releaseImage();
      publish("预览已过期，请重新核对。");
      return;
    }

    await start(preview);
  }

  /** 在第一个异步边界前占用回合并清掉附件，回答完成后仅保留文字。 */
  async function start(turn: NonNullable<SessionView["preview"]>) {
    if (!model) {
      return;
    }
    const { id, messages } = turn;
    const question = messages.at(-1)!.text;
    const run = { id, question, answer: "" };
    const active = new AbortController();
    controller = active;
    state.running = run;
    state.draft = "";
    releaseImage();
    publish("正在思考…");

    try {
      for await (const delta of answer(model, messages, active.signal)) {
        if (controller !== active) {
          return;
        }
        run.answer += delta;
        publish("正在回答…");
      }

      // 中止或重置之后，迟到的文本不能重新进入后续模型上下文。
      if (controller !== active) {
        return;
      }
      if (!run.answer.trim()) {
        throw new ChatError("没有收到有效回答，请重试。");
      }

      state.history = Object.freeze([
        ...state.history.slice(-14),
        Object.freeze({ role: "user" as const, text: question }),
        Object.freeze({ role: "assistant" as const, text: run.answer }),
      ]);
      finish("回答完成");
    } catch (error) {
      if (controller === active) {
        state.draft = question;
        const reason = error instanceof ChatError ? error.message : "连接失败或超时，请重试。";
        finish(reason + (messages.at(-1)?.image ? " 需重新框选截图。" : ""));
      }
    }
  }

  function finish(status: string) {
    controller = undefined;
    state.running = undefined;
    publish(status);
  }

  /** 立即收回旧回合的提交资格，允许用户在底层请求退出前开始下一轮。 */
  function cancel(id: number) {
    if (state.running?.id === id) {
      const active = controller;
      state.draft = state.running.question;
      finish("已停止，未完成的回答不加入历史。");
      active?.abort();
    }
  }

  function closePanel() {
    state.preview = undefined;
    releaseImage();
    if (!state.background && state.running) {
      cancel(state.running.id);
    } else if (!state.running) {
      publish("");
    }
  }

  function reset() {
    const active = controller;
    releaseImage();
    state.preview = undefined;
    state.history = [];
    state.draft = "";
    finish("");
    active?.abort();
  }

  return {
    observe,
    /** 仅在用户明确选择新对话时清空历史。未发送的草稿和手动附件仍留在编辑器。 */
    useModel(next: Model, newConversation = false) {
      if (state.running || (state.history.length && !newConversation)) {
        return false;
      }
      if (newConversation) {
        state.history = [];
      }
      state.preview = undefined;
      model = next;
      state.target = next.target;
      publish("");
      return true;
    },
    edit,
    attach,
    send,
    submit,
    revise,
    decide,
    cancel,
    closePanel,
    reset,
    snapshot,
    setBackground(enabled: boolean) {
      state.background = enabled;
      publish(state.status);
    },
  };
}

export type ChatSession = ReturnType<typeof createSession>;
