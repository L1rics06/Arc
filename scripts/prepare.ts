const result = await Bun.build({
  entrypoints: ["src/experiments/phase0.ts", "src/demo.ts"],
  target: "bun", naming: "[name].js", outdir: ".lab/desktop",
});
if (!result.success) throw new AggregateError(result.logs);
const list = Array.from({ length: 100 }, (_, i) => ({
  id: "sample-" + i, entry: "probe", version: 1,
}));
await Bun.write(".lab/desktop/manifests.json", JSON.stringify(list));
export {};
