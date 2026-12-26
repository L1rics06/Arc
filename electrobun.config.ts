import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "ArcLab", identifier: "local.arc.phase0", version: "0.0.1" },
  build: {
    bun: { entrypoint: "src/desktop/index.ts" },
    copy: { ".lab/desktop": "probe" },
    win: { defaultRenderer: "native", bundleCEF: false, bundleWGPU: false },
  },
  runtime: { exitOnLastWindowClosed: false },
  release: { generatePatch: false },
} satisfies ElectrobunConfig;
