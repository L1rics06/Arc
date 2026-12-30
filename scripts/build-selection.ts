import { mkdirSync } from "node:fs";
import { join } from "node:path";

// 用 Windows 随附的 .NET Framework 编译单次选区窗口，避免每次按键启动脚本解释器。
const framework = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
);
const compiler = join(framework, "csc.exe");
mkdirSync(".lab", { recursive: true });
const result = Bun.spawnSync(
  [
    compiler,
    "/nologo",
    "/optimize+",
    "/target:winexe",
    "/platform:x64",
    "/codepage:65001",
    ...["WindowsBase", "PresentationCore", "PresentationFramework"].map(
      (name) => "/reference:" + join(framework, "WPF", name + ".dll"),
    ),
    "/reference:System.Xaml.dll",
    "/resource:src/desktop/SelectionToolbar.xaml,SelectionToolbar.xaml",
    "/out:" + join(".lab", "QuickSelection.exe"),
    join("src", "desktop", "QuickSelection.cs"),
    join("src", "desktop", "SelectionArt.cs"),
  ],
  { stdout: "inherit", stderr: "inherit", windowsHide: true },
);
if (!result.success) {
  throw new Error("无法构建 Windows 快速选区窗口。");
}

// 仅在独立测试命令中加载程序集。直接读 UTF-8，避免 Windows PowerShell 按本地代码页解析。
if (Bun.argv.includes("--test")) {
  const test = Bun.spawnSync(
    [
      join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText('scripts/test-selection.ps1')))",
    ],
    { stdout: "inherit", stderr: "inherit", windowsHide: true },
  );
  if (!test.success) {
    throw new Error("截图工具栏验证失败。");
  }
}
