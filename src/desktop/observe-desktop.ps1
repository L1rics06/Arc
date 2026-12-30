# 仅在交互桌面上读取一次主显示器画面。探测模式只回答桌面是否可用；Arc 自己的窗口会被遮住。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class ArcDesktop {
  [StructLayout(LayoutKind.Sequential)]
  private struct Rect {
    public int Left, Top, Right, Bottom;
  }

  [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
  [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern bool GetUserObjectInformation(IntPtr desk, int index, StringBuilder result, int size, out int length);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

  private delegate void WinEventProc(IntPtr hook, uint kind, IntPtr hwnd,
    int objectId, int childId, uint threadId, uint time);
  [DllImport("user32.dll")]
  private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module,
    WinEventProc callback, uint processId, uint threadId, uint flags);
  [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);

  private const uint DesktopSwitch = 0x20;
  private const int Limit = 4194304;
  // 钩子回调要活到卸载为止，交给原生代码后仍由这个静态字段持有。
  private static readonly WinEventProc invalidate = Changed;
  private static bool changed;
  private static bool watching;
  private static Stream output;

  // 锁屏、UAC 安全桌面或无访问权时不能采样。
  private static bool Interactive() {
    const uint ReadObjects = 1;
    const int Name = 2;
    IntPtr desk = OpenInputDesktop(0, false, ReadObjects);
    if (desk == IntPtr.Zero) { return false; }
    try {
      var name = new StringBuilder(128);
      int needed;
      return GetUserObjectInformation(desk, Name, name, name.Capacity * 2, out needed)
        && String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
    } finally {
      CloseDesktop(desk);
    }
  }

  // 桌面切换（含锁屏）后本轮作废。先写一个字节让宿主取消，再结束进程。
  private static void Changed(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint threadId, uint time) {
    changed = true;
    if (watching) {
      watching = false;
      try {
        output.WriteByte(0);
        output.Flush();
      } catch (IOException) {
        // 宿主已退出。
      }
      Application.ExitThread();
    }
  }

  // 只遮住宿主列出的窗口。句柄不可见或已销毁时跳过；线程已按物理像素取坐标，与主屏范围一致。
  private static Rectangle[] Covered(string handles, Rectangle screen) {
    var areas = new System.Collections.Generic.List<Rectangle>();
    foreach (var text in handles.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) {
      long value;
      Rect rect;
      // .NET Framework 没有 IntPtr.TryParse，先按整数解析再构造句柄。
      if (!long.TryParse(text, out value) || value <= 0) { continue; }
      IntPtr hwnd = new IntPtr(value);
      if (!IsWindowVisible(hwnd) || !GetWindowRect(hwnd, out rect)) { continue; }
      var area = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
      area.Intersect(screen);
      if (!area.IsEmpty) { areas.Add(area); }
    }
    return areas.ToArray();
  }

  // 整屏只有一个颜色时视为熄屏或空白，不交给模型。
  private static bool Uniform(Bitmap frame) {
    var first = frame.GetPixel(0, 0);
    for (int y = 0; y < frame.Height; y += Math.Max(1, frame.Height / 32)) {
      for (int x = 0; x < frame.Width; x += Math.Max(1, frame.Width / 32)) {
        if (frame.GetPixel(x, y) != first) { return false; }
      }
    }
    return true;
  }

  // 按比例缩小，尺寸向下取整。
  private static Bitmap Scaled(Bitmap source, double scale) {
    var result = new Bitmap(Math.Max(1, (int)(source.Width * scale)), Math.Max(1, (int)(source.Height * scale)), PixelFormat.Format24bppRgb);
    using (var graphics = Graphics.FromImage(result)) {
      graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
      graphics.DrawImage(source, 0, 0, result.Width, result.Height);
    }
    return result;
  }

  // 长边压到 1280 以内控制上传体积，仍超出 4 MiB 时继续缩小。
  private static byte[] Encode(Bitmap frame) {
    Bitmap current = Scaled(frame, Math.Min(1.0, 1280.0 / Math.Max(frame.Width, frame.Height)));
    try {
      for (;;) {
        byte[] png;
        using (var stream = new MemoryStream()) {
          current.Save(stream, ImageFormat.Png);
          png = stream.ToArray();
        }
        if (png.Length <= Limit) { return png; }
        // PNG 体积与像素数近似成正比，按超出比例的平方根继续缩小。
        Bitmap next = Scaled(current, Math.Min(0.9, Math.Sqrt(Limit / (double)png.Length)));
        current.Dispose();
        current = next;
      }
    } finally {
      current.Dispose();
    }
  }

  // 采一帧主屏并遮住 Arc 的窗口：不必为采图而闪动胶囊或面板，对话内容也不会被发给模型。
  private static byte[] Capture(string handles) {
    // 主显示器原点固定为 (0,0)。先设 DPI 上下文再取尺寸，得到物理像素；
    // 不用 WinForms 的 Screen，它会缓存第一次访问时的逻辑坐标。
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    Rectangle screen = new Rectangle(0, 0, GetSystemMetrics(0), GetSystemMetrics(1));
    if (screen.Width < 2 || screen.Height < 2) { return null; }
    using (var frame = new Bitmap(screen.Width, screen.Height, PixelFormat.Format24bppRgb)) {
      using (var graphics = Graphics.FromImage(frame)) {
        graphics.CopyFromScreen(screen.X, screen.Y, 0, 0, frame.Size);
        if (Uniform(frame)) { return null; }
        using (var brush = new SolidBrush(Color.FromArgb(16, 17, 20))) {
          foreach (Rectangle area in Covered(handles ?? "", screen)) {
            graphics.FillRectangle(brush, area.X - screen.X, area.Y - screen.Y, area.Width, area.Height);
          }
        }
      }
      // 遮住 Arc 之后没有别的画面，同样不值得分析。
      return Uniform(frame) ? null : Encode(frame);
    }
  }

  // 宿主意外退出时，即使消息循环阻塞也能回收这个一次性进程。
  public static void Sample(string handles, bool probe) {
    using (var timer = new System.Threading.Timer(delegate { Environment.Exit(1); }, null, 150000, -1)) {
      Run(handles, probe);
    }
  }

  private static void Run(string handles, bool probe) {
    var stream = Console.OpenStandardOutput();
    byte[] header = Encoding.ASCII.GetBytes("desktop\n");
    if (!Interactive()) { return; }
    if (probe) {
      stream.Write(header, 0, header.Length);
      stream.Flush();
      return;
    }

    // 事件订阅与采集都在这个线程的消息循环里运行。
    IntPtr hook = SetWinEventHook(DesktopSwitch, DesktopSwitch, IntPtr.Zero, invalidate, 0, 0, 0);
    if (hook == IntPtr.Zero) { throw new InvalidOperationException(); }
    try {
      byte[] png = Capture(handles);
      if (png == null) { return; }

      // 发送前先处理采集期间积压的切换事件。
      Application.DoEvents();
      if (changed || !Interactive()) { return; }
      byte[] size = BitConverter.GetBytes(header.Length + png.Length);
      stream.Write(size, 0, size.Length);
      stream.Write(header, 0, header.Length);
      stream.Write(png, 0, png.Length);
      stream.Flush();
      Array.Clear(png, 0, png.Length);

      // 发送完成后只保留事件监听。宿主结束本轮时结束进程，期间任何字节都是失效信号。
      watching = true;
      output = stream;
      if (!changed) { Application.Run(); }
    } finally {
      UnhookWinEvent(hook);
    }
  }
}
"@

[ArcDesktop]::Sample($env:ARC_OBSERVE_COVER, $env:ARC_OBSERVE_MODE -eq "probe")
