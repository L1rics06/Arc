import type { ElectrobunConfig } from "electrobun";
import { version } from "./package.json";

export default {
  app: { name: "Arc", identifier: "local.arc.desktop", version },
  build: {
    bun: { entrypoint: "src/desktop/index.ts" },
    copy: {
      ".lab/demo.js": "demo.js",
      ".lab/QuickSelection.exe": "QuickSelection.exe",
      ".lab/settings.js": "settings.js",
      ".lab/panel.js": "panel.js",
      ".lab/dock.js": "dock.js",
      "node_modules/katex/LICENSE": "licenses/katex.txt",
      "node_modules/markdown-it/LICENSE": "licenses/markdown-it.txt",
      "node_modules/mdurl/LICENSE": "licenses/mdurl.txt",
      "node_modules/entities/LICENSE": "licenses/entities.txt",
      "node_modules/linkify-it/LICENSE": "licenses/linkify-it.txt",
      "node_modules/punycode.js/LICENSE-MIT.txt": "licenses/punycode.js.txt",
      "node_modules/uc.micro/LICENSE.txt": "licenses/uc.micro.txt",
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
