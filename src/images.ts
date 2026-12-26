// P09，固定三帧。只检查处理结果一致性，不做安全校验。
import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert/strict";

const lib = dlopen("ntdll.dll", {
  RtlComputeCrc32: { args: [FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
});
const crc32 = (b: Uint8Array) => lib.symbols.RtlComputeCrc32(0, ptr(b), b.byteLength) >>> 0;

function makeFrame(seed: number) {
  const px = new Uint8Array(1280 * 720 * 4);
  let s = seed;
  for (let i = 0; i < px.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    px[i] = s >>> 24;
  }
  return px;
}

const mode = process.argv[2];
if (mode === "--child") {
  const data = new Uint8Array(await Bun.stdin.arrayBuffer());
  console.log(JSON.stringify({ value: crc32(data), rss: process.memoryUsage.rss() }));
} else if (mode === "--hang") {
  console.log("ready");
  await Bun.sleep(60000);
} else if (mode === "--fail") {
  process.exitCode = 3;
} else {
  const frames = [1, 7, 99].map(makeFrame);
  const now = () => performance.now();
  const t0 = now();
  const nativeCrc = frames.map(crc32);
  const nativeMs = now() - t0;
  const nativeRSS = process.memoryUsage.rss();
  const t1 = now();
  const childCrc: number[] = [];
  const childRSS: number[] = [];
  const launch = (arg: string, input?: Uint8Array) =>
    Bun.spawn([process.execPath, import.meta.path, arg], {
      stdin: input ?? "ignore", stdout: "pipe", stderr: "inherit", timeout: 5000,
    });
  for (const frame of frames) {
    const p = launch("--child", frame);
    const out = await new Response(p.stdout).text();
    assert.equal(await p.exited, 0);
    const result = JSON.parse(out);
    childCrc.push(result.value);
    childRSS.push(result.rss);
  }
  const childMs = now() - t1;
  assert.deepEqual(childCrc, nativeCrc);
  const hang = launch("--hang");
  assert.equal(new TextDecoder().decode((await hang.stdout.getReader().read()).value).trim(), "ready");
  const t2 = now();
  hang.kill();
  await hang.exited;
  const cancelMs = now() - t2;
  assert.ok(cancelMs < 4000);
  assert.equal(await launch("--fail").exited, 3);
  assert.equal(crc32(frames[0]!), nativeCrc[0]);
  console.log(JSON.stringify({ bun: Bun.version, frames: frames.length,
    bytesPerFrame: frames[0]!.length, nativeCrc, childCrc, nativeMs, childMs, cancelMs,
    nativeRSS, childRSS, parentRSS: process.memoryUsage.rss(), failureIsolated: true }));
}
lib.close();
