const result = await Bun.build({
  entrypoints: ["src/runtime.ts", "src/phase1.ts"], target: "bun", outdir: ".lab/bundle",
});
if (!result.success) throw new AggregateError(result.logs);
const list = Array.from({ length: 100 }, (_, i) => ({
  id: "sample-" + i, entry: "probe", version: 1,
}));
await Bun.write(".lab/bundle/manifests.json", JSON.stringify(list));
export {};
