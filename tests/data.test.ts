import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDataCore } from "../src/data";
import type { DataScope } from "../src/data/contracts";

const start = Date.parse("2026-12-27T15:00:00+08:00");
const minute = 60_000;
const original = {
  operationId: "create",
  id: "meeting",
  title: "合成会议",
  startsAt: start,
  remindBeforeMinutes: 30,
};
const update = {
  ...original,
  operationId: "move",
  expectedRevision: 1,
  startsAt: start + 60 * minute,
};
const claim = { id: original.id, operationId: "first", expectedRevision: 1 };
const result = { ...claim, operationId: "result", claimId: "first", outcome: "delivered" } as const;

const stores = new Set<ReturnType<typeof openDataCore>>();
const temp = new Set<string>();
afterEach(() => {
  for (const store of stores) {
    store.close();
  }
  stores.clear();

  for (const dir of temp) {
    unlinkSync(join(dir, "test.sqlite"));
    rmdirSync(dir);
  }
  temp.clear();
});

function filename() {
  const dir = mkdtempSync(join(tmpdir(), "arc-data-"));
  temp.add(dir);
  return join(dir, "test.sqlite");
}

/** 合成宿主用可调时钟代替真实计时器。各测试独立创建信号和连接。 */
function setup(path = ":memory:") {
  let time = start - 30 * minute;
  const store = openDataCore(path, () => time);
  stores.add(store);

  const controller = new AbortController();
  const bind = (options: Partial<DataScope> = {}) =>
    store.bind({
      owner: "user",
      project: "work",
      signal: controller.signal,
      expiresAt: start + 24 * 60 * minute,
      access: ["schedule.read", "history.read", "schedule.write", "reminder.dispatch"],
      isCurrent: () => true,
      authorize: () => true,
      ...options,
    });

  return {
    ...bind(),
    bind,
    store,
    controller,
    at(now: number) {
      time = now;
    },
  };
}

test("改期与历史原子保存，重开数据库后旧提醒失效，新提醒只领取一次", () => {
  const path = filename();
  const first = setup(path);
  first.at(start - 120 * minute);
  first.schedules.create(original);
  first.schedules.update(update);
  first.store.close();

  const next = setup(path);
  expect(next.schedules.list()).toMatchObject([{ revision: 2, startsAt: update.startsAt }]);
  expect(next.schedules.due()).toEqual([]);
  expect(() => next.delivery.claim(claim)).toThrow("revision conflict");

  const current = { ...claim, expectedRevision: 2 };
  expect(() => next.delivery.claim(current)).toThrow("not due");
  next.at(start + 30 * minute);
  expect(next.schedules.due()).toHaveLength(1);
  expect(next.delivery.claim(current).acquired).toBe(true);
  expect(next.delivery.claim(current).acquired).toBe(false);
  expect(() => next.delivery.claim({ ...current, operationId: "another" })).toThrow("not due");

  next.delivery.resolve({ ...result, expectedRevision: 2 });
  expect(next.schedules.due()).toEqual([]);
  expect(next.schedules.get(original.id)?.delivery).toBe("delivered");
  const history = next.events.query(original.id);
  expect(history.map((event) => event.kind)).toEqual(["create", "update", "claim", "resolve"]);
  expect(history[0]?.remindAt).toBe(start - 30 * minute);
  expect(JSON.stringify(history)).not.toContain(original.title);
});

test("多连接写入时旧版本冲突，旧操作重放只返回原回执", () => {
  const path = filename();
  const first = setup(path);
  const second = setup(path);
  const receipt = first.schedules.create(original);
  const moved = second.schedules.update(update);

  expect(() => first.schedules.update({ ...update, operationId: "stale" })).toThrow(
    "revision conflict",
  );
  expect(() => first.schedules.cancel({ ...claim, operationId: "cancel" })).toThrow(
    "revision conflict",
  );
  expect(() => second.schedules.update({ ...update, title: "其他" })).toThrow("operation conflict");
  expect(first.schedules.create(original)).toEqual(receipt);
  expect(first.schedules.update(update)).toEqual(moved);
  expect(first.schedules.get(original.id)?.revision).toBe(2);
  expect(first.events.query(original.id)).toHaveLength(2);
});

test("取消计划保留历史，重放创建请求不会复活提醒", () => {
  const { schedules, events, delivery } = setup();
  const created = schedules.create(original);
  const cancel = { ...claim, operationId: "cancel" };
  const cancelled = schedules.cancel(cancel);

  expect(schedules.create(original)).toEqual(created);
  expect(schedules.cancel(cancel)).toEqual(cancelled);
  expect(schedules.due()).toBeEmpty();
  expect(schedules.list()).toBeEmpty();
  expect(schedules.get(original.id)).toMatchObject({
    revision: 2,
    status: "cancelled",
    remindAt: null,
  });
  expect(events.query(original.id)).toHaveLength(2);
  expect(() => delivery.claim(claim)).toThrow();
  expect(() => schedules.create({ ...original, operationId: "new" })).toThrow("exists");
});

test("未知投递跨重启保持待核对，明确未送达才允许以新标识重试", () => {
  const path = filename();
  const initial = setup(path);
  initial.schedules.create(original);
  initial.delivery.claim(claim);
  initial.store.close();

  const { schedules, delivery } = setup(path);
  expect(delivery.unconfirmed().map((event) => event.operationId)).toEqual(["first"]);
  expect(schedules.due()).toBeEmpty();
  expect(delivery.claim(claim).acquired).toBe(false);
  expect(() => delivery.resolve({ ...result, claimId: "unknown" })).toThrow("unknown claim");

  const failed = { ...result, outcome: "not-delivered" } as const;
  const receipt = delivery.resolve(failed);
  expect(delivery.resolve(failed)).toEqual(receipt);
  expect(schedules.due()).toHaveLength(1);
  expect(delivery.claim({ ...claim, operationId: "retry" }).acquired).toBe(true);
  expect(() => delivery.resolve({ ...result, operationId: "late" })).toThrow("claim resolved");
  expect(delivery.unconfirmed().map((event) => event.operationId)).toEqual(["retry"]);
});

test("只改标题保留原领取和送达结果，原回执不能触发重复投递", () => {
  const { schedules, delivery } = setup();
  schedules.create(original);
  delivery.claim(claim);

  const rename = { ...original, operationId: "rename", title: "新标题", expectedRevision: 1 };
  schedules.update(rename);
  expect(schedules.due()).toBeEmpty();
  expect(delivery.unconfirmed()).toHaveLength(1);

  delivery.resolve(result);
  schedules.update({ ...rename, operationId: "again", expectedRevision: 2, title: "确认标题" });
  expect(schedules.get(original.id)).toMatchObject({
    title: "确认标题",
    revision: 3,
    delivery: "delivered",
  });
  expect(schedules.due()).toBeEmpty();
  expect(delivery.unconfirmed()).toBeEmpty();
});

test("旧版迟到的送达确认只补历史，不能替新版完成投递", () => {
  const { schedules, delivery, events, at } = setup();
  schedules.create(original);
  delivery.claim(claim);
  schedules.update(update);
  delivery.resolve(result);

  at(update.startsAt - minute);
  expect(schedules.due()[0]?.revision).toBe(2);
  expect(delivery.unconfirmed()).toBeEmpty();
  expect(events.query(original.id).at(-1)?.revision).toBe(1);
});

test("用户、项目、权限和确认内容相互独立，用户草稿授权不能代替日程授权", () => {
  const { schedules, bind } = setup();
  schedules.create(original);
  for (const other of [bind({ owner: "other" }), bind({ project: "other" })]) {
    expect(other.schedules.get(original.id)).toBeNull();
    expect(other.events.query(original.id)).toBeEmpty();
    expect(other.schedules.due()).toBeEmpty();
    other.schedules.create({ ...original, title: "另一个项目" });
  }

  const read = bind({ access: ["schedule.read"] });
  expect(read.schedules.get(original.id)?.title).toBe(original.title);
  expect(() => read.events.query(original.id)).toThrow("denied");
  expect(() => read.delivery.claim(claim)).toThrow("denied");
  expect(() => read.schedules.update(update)).toThrow("denied");

  const confirmed = bind({
    authorize: (change) =>
      change.kind === "update" && change.startsAt === update.startsAt && Object.isFrozen(change),
  });
  expect(() => confirmed.schedules.update({ ...update, startsAt: start })).toThrow("denied");
  expect(confirmed.schedules.update(update).revision).toBe(2);
});

test("最后一次授权复查失败时事务同时回滚日程和历史", () => {
  const { bind, schedules, events } = setup();
  schedules.create(original);
  let checks = 0;
  const scoped = bind({ isCurrent: () => ++checks < 3 });
  expect(() => scoped.schedules.update(update)).toThrow("denied");

  expect(schedules.get(original.id)?.revision).toBe(1);
  expect(events.query(original.id)).toHaveLength(1);
  expect(schedules.update(update).revision).toBe(2);
});

test("到期、撤权和关闭废止旧句柄，重放同样需要有效权限", () => {
  const { store, bind, schedules, controller } = setup();
  schedules.create(original);
  expect(() => bind({ expiresAt: start - 30 * minute }).schedules.list()).toThrow("denied");

  controller.abort();
  expect(() => schedules.create(original)).toThrow("denied");
  expect(() => schedules.get(original.id)).toThrow("denied");

  store.close();
  store.close();
  expect(() => bind()).toThrow("invalid scope");
});

test("允许不设提醒，拒绝非法参数与重复标识的变造请求", () => {
  const { schedules, events, at } = setup();
  for (const patch of [
    { startsAt: NaN },
    { title: " " },
    { id: "../id" },
    { remindBeforeMinutes: -1 },
    { remindBeforeMinutes: 0.5 },
  ]) {
    expect(() => schedules.create({ ...original, ...patch })).toThrow();
  }
  expect(events.query(original.id)).toBeEmpty();

  schedules.create({ ...original, remindBeforeMinutes: null });
  expect(() => schedules.create({ ...original, remindBeforeMinutes: NaN })).toThrow();
  at(start);
  expect(schedules.due()).toBeEmpty();
  expect(schedules.get(original.id)?.delivery).toBe("none");
});

test("打开未知版本的数据库时拒绝写入", () => {
  const path = filename();
  const db = new Database(path);
  db.run("PRAGMA user_version = 9");
  db.close();

  expect(() => setup(path)).toThrow("unsupported data store");
});
