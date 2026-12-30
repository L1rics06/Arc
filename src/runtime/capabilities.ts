import type { Context } from "cordis";
import type { Contract, Expression, Port, Requirement, Value, Watch } from "../capabilities";
import { isId } from "../contracts";
import { type Grant, mountExpression } from "./interpreter";

// 首版只接纳可同步撤销的订阅与约束，避免把未完成的异步清理当成已释放。
export type Release = () => undefined;
export type Provider = Requirement &
  (
    | {
        op: "call";
        input: Port;
        output: Port;
        run(input: Value, signal: AbortSignal): Value | Promise<Value>;
      }
    | { op: "watch"; read(): boolean; subscribe(notify: () => void): Release }
    | { op: "constrain"; acquire(): Release }
  );

export interface Binding {
  readonly provider: Provider;
  readonly requirement: Requirement;
}

type Signature = Pick<Contract, "input" | "output">;

/** 从宿主清单固定一个提供者。预览、执行和授权共用这一版，表达式不能自行声明效应。 */
function bind(provider: Provider): Binding {
  const { id, version, op, effects, resources } = provider;
  if (!isId(id) || !Number.isSafeInteger(version) || version < 1) {
    throw Error("invalid provider");
  }

  const requirement = Object.freeze({
    id,
    version,
    op,
    effects: Object.freeze([...effects]),
    resources: Object.freeze([...resources]),
  });
  return {
    requirement,
    provider: Object.freeze({
      ...provider,
      effects: requirement.effects,
      resources: requirement.resources,
    }),
  };
}

/** 限定数据树的字段，避免预览中出现解释器不会执行的附加指令。 */
function fields(node: object, expected: string) {
  if (Object.keys(node).sort().join(",") !== expected) {
    throw Error("invalid expression fields");
  }
}

/** 检查整棵数据树，固定依赖与端口。此时不订阅、不申请权限，也不调用提供者。 */
export function prepare(expression: Expression, providers: readonly Provider[]) {
  const catalog = new Map<string, Binding>();
  for (const provider of providers) {
    if (catalog.has(provider.id)) {
      throw Error("duplicate provider");
    }
    catalog.set(provider.id, bind(provider));
  }

  const dependencies = new Map<string, Requirement>();
  let remaining = 256;

  function resolve(ref: Watch | Extract<Expression, { id: string }>) {
    fields(ref, "id,op,version");
    const binding = catalog.get(ref.id);
    if (!binding || binding.provider.op !== ref.op || binding.provider.version !== ref.version) {
      throw Error("unavailable provider");
    }

    dependencies.set(ref.id, binding.requirement);
    return binding.provider;
  }

  /** 包括未选中的分支也要验证。限制节点数，循环和过深的嵌套一律拒绝。 */
  function check(node: Expression): Signature {
    if (--remaining < 0 || !node || typeof node !== "object") {
      throw Error("invalid expression");
    }
    Object.freeze(node);
    switch (node.op) {
      case "call":
      case "constrain": {
        const provider = resolve(node);
        return provider.op === "call" ? provider : { input: "unit", output: "unit" };
      }
      case "define":
        fields(node, "body,name,op");
        if (!isId(node.name)) {
          throw Error("invalid name");
        }
        return check(node.body);
      case "compose":
      case "sequence": {
        fields(node, "first,op,then");
        const first = check(node.first);
        const then = check(node.then);
        if ((node.op === "compose" ? first.output : first.input) !== then.input) {
          throw Error("incompatible ports");
        }
        return { input: first.input, output: then.output };
      }
      case "choose": {
        fields(node, "no,op,test,yes");
        const test = check(node.test);
        const yes = check(node.yes);
        const no = check(node.no);
        if (
          test.output !== "boolean" ||
          test.input !== yes.input ||
          yes.input !== no.input ||
          yes.output !== no.output
        ) {
          throw Error("incompatible branches");
        }
        return yes;
      }
      case "during":
        fields(node, "body,condition,op");
        if (node.condition?.op !== "watch") {
          throw Error("invalid condition");
        }
        resolve(Object.freeze(node.condition));
        return { input: check(node.body).input, output: "unit" };
      default:
        throw Error("unknown operation");
    }
  }

  const tree = structuredClone(expression);
  const { input, output } = check(tree);
  const contract: Contract = Object.freeze({
    input,
    output,
    dependencies: Object.freeze([...dependencies.values()]),
  });

  // 一旦有资源未能确认释放，不允许用这份绑定重挂。其他实例保留各自的释放入口。
  let quarantined = false;
  function quarantine() {
    quarantined = true;
  }

  return Object.freeze({
    tree,
    contract,
    /** 每次挂载分别绑定授权和 Cordis 生命周期，复用定义不会复用上次的权限。 */
    mount(ctx: Context, value: Value, grant: Grant) {
      if (quarantined) {
        throw Error("quarantined");
      }
      return mountExpression(ctx, tree, contract, catalog, value, grant, quarantine);
    },
  });
}
