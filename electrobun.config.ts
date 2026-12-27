import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "Arc", identifier: "local.arc.desktop", version: "0.0.1" },
  build: {
    bun: { entrypoint: "src/desktop/index.ts" },
    copy: { ".lab/demo.js": "demo.js", ".lab/panel.js": "panel.js" },
    win: { defaultRenderer: "native", bundleCEF: false, bundleWGPU: false },
  },
  runtime: { exitOnLastWindowClosed: false },
  release: { generatePatch: false },
} satisfies ElectrobunConfig;
