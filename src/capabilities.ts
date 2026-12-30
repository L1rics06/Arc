/** 表达式只携带数据。提供者实现、权限和运行实例都由宿主另行绑定。 */
export type Reference = Readonly<{ id: string; version: number }>;
export type Watch = Reference & { readonly op: "watch" };
export type Expression =
  | (Reference & { readonly op: "call" | "constrain" })
  | Readonly<{ op: "define"; name: string; body: Expression }>
  | Readonly<{ op: "compose" | "sequence"; first: Expression; then: Expression }>
  | Readonly<{ op: "choose"; test: Expression; yes: Expression; no: Expression }>
  | Readonly<{ op: "during"; condition: Watch; body: Expression }>;

export type Value = string | boolean | null;
export type Port = "string" | "boolean" | "unit";

/** 只包含可向调用方展示的依赖信息，保留每项效应与资源所属的具体提供者。 */
export interface Requirement extends Reference {
  readonly op: "call" | "watch" | "constrain";
  readonly effects: readonly string[];
  readonly resources: readonly string[];
}

export interface Contract {
  readonly input: Port;
  readonly output: Port;
  readonly dependencies: readonly Requirement[];
}
