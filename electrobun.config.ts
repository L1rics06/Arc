import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "Arc", identifier: "local.arc.desktop", version: "0.0.1" },
  build: {
    bun: { entrypoint: "src/desktop/index.ts" },
    copy: {
      ".lab/demo.js": "demo.js",
      ".lab/panel.js": "panel.js",
      ".lab/dock.js": "dock.js",
      "licenses/lobe-icons.txt": "licenses/lobe-icons.txt",
      "node_modules/@fontsource-variable/noto-sans-sc/index.css": "fonts/index.css",
      "node_modules/@fontsource-variable/noto-sans-sc/LICENSE": "fonts/LICENSE",
      "node_modules/@fontsource-variable/noto-sans-sc/files": "fonts/files",
    },
    win: { defaultRenderer: "native", bundleCEF: false, bundleWGPU: false },
  },
  runtime: { exitOnLastWindowClosed: false },
  release: { generatePatch: false },
} satisfies ElectrobunConfig;
