import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "ArcLab", identifier: "local.arc.phase0", version: "0.0.1" },
  build: {
    bun: { entrypoint: "src/index.ts" },
    copy: { ".lab/bundle": "probe" },
    win: { defaultRenderer: "native", bundleCEF: false, bundleWGPU: false },
  },
  runtime: { exitOnLastWindowClosed: false },
  release: { generatePatch: false },
} satisfies ElectrobunConfig;
