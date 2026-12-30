using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

// 快捷键和附件入口共用一个临时窗口。松手只冻结选区，确认才向宿主写出图片。
sealed class QuickSelection : Window {
  [DllImport("user32.dll")]
  static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")]
  static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")]
  static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("dwmapi.dll")]
  static extern int DwmFlush();
  [DllImport("gdi32.dll")]
  static extern bool DeleteObject(IntPtr bitmap);

  static readonly string[] modes = { "Move", "Box", "Oval", "Arrow", "Pen", "Cover" };
  static readonly Dictionary<Key, string> keys = new Dictionary<Key, string> {
    { Key.Tab, "Again" }, { Key.M, "Move" }, { Key.R, "Box" }, { Key.O, "Oval" },
    { Key.A, "Arrow" }, { Key.P, "Pen" }, { Key.B, "Cover" }, { Key.C, "Color" },
    { Key.W, "Weight" }, { Key.Z, "Undo" }, { Key.Y, "Redo" }
  };

  readonly Drawing.Rectangle desktop = Forms.SystemInformation.VirtualScreen;
  readonly Canvas surface = new Canvas();
  readonly RectangleGeometry hole = new RectangleGeometry();
  readonly Rectangle edge = new Rectangle {
    Stroke = Brushes.LightSkyBlue, StrokeThickness = 2, IsHitTestVisible = false
  };
  readonly TextBlock size = new TextBlock {
    Foreground = Brushes.White, Padding = new Thickness(10, 4, 10, 4), IsHitTestVisible = false,
    Background = new SolidColorBrush(Color.FromArgb(237, 25, 28, 36))
  };
  readonly Border toolbar;
  readonly SelectionArt art = new SelectionArt();
  Rect area = Rect.Empty;
  Point? start;
  string zone;
  double scale = 1;
  bool loading;
  bool confirming;
  bool confirmWhenReady;
  byte[] result;

  // 取消或超时不输出任何数据。正常结束时只输出合成后的选区。
  [STAThread]
  static int Main() {
    try {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      var window = new QuickSelection();
      window.ShowDialog();
      if (window.result != null) {
        using (var output = Console.OpenStandardOutput()) {
          output.Write(window.result, 0, window.result.Length);
        }
      }
      return 0;
    } catch {
      return 1;
    }
  }

  QuickSelection() {
    Title = "Arc selection";
    WindowStyle = WindowStyle.None;
    ResizeMode = ResizeMode.NoResize;
    AllowsTransparency = true;
    Background = Brushes.Transparent;
    ShowInTaskbar = false;
    Topmost = true;
    Cursor = Cursors.Cross;
    WindowStartupLocation = WindowStartupLocation.Manual;

    var root = new Canvas();
    Content = root;
    root.Children.Add(surface);
    surface.Width = desktop.Width;
    surface.Height = desktop.Height;
    var outer = new RectangleGeometry(new Rect(0, 0, desktop.Width, desktop.Height));
    surface.Children.Add(new System.Windows.Shapes.Path {
      Fill = new SolidColorBrush(Color.FromArgb(102, 7, 12, 21)),
      Data = new CombinedGeometry(GeometryCombineMode.Exclude, outer, hole)
    });
    surface.Children.Add(art);
    surface.Children.Add(edge);
    surface.Children.Add(size);

    // 从程序内嵌资源读取固定工具栏，不接受外部 XAML。
    using (var stream = typeof(QuickSelection).Assembly.GetManifestResourceStream("SelectionToolbar.xaml")) {
      toolbar = (Border)XamlReader.Load(stream);
    }
    foreach (UIElement child in ((WrapPanel)toolbar.Child).Children) {
      var button = child as Button;
      if (button != null) {
        button.Click += (sender, e) => Command(((Button)sender).Name);
      }
    }
    surface.Children.Add(toolbar);
    Reset();

    SourceInitialized += (sender, e) => PositionWindow();
    ContentRendered += (sender, e) => Activate();
    MouseRightButtonDown += (sender, e) => Close();
    surface.MouseLeftButtonDown += Begin;
    surface.MouseMove += Drag;
    surface.MouseLeftButtonUp += Release;
  }

  // 选区始终使用虚拟桌面物理像素。工具栏和标签按系统缩放显示。
  void PositionWindow() {
    var handle = new WindowInteropHelper(this).Handle;
    SetWindowPos(handle, new IntPtr(-1), desktop.X, desktop.Y, desktop.Width, desktop.Height, 0);
    scale = PresentationSource.FromVisual(this).CompositionTarget.TransformToDevice.M11;
    surface.RenderTransform = new ScaleTransform(1 / scale, 1 / scale);
    toolbar.LayoutTransform = size.LayoutTransform = new ScaleTransform(scale, scale);
  }

  void Reset() {
    area = Rect.Empty;
    hole.Rect = Rect.Empty;
    art.Reset();
    edge.Visibility = toolbar.Visibility = size.Visibility = Visibility.Collapsed;
    Cursor = Cursors.Cross;
    confirming = false;
    confirmWhenReady = false;
  }

  static void Place(UIElement item, double x, double y) {
    Canvas.SetLeft(item, x);
    Canvas.SetTop(item, y);
  }

  void BoundsFor(Rect rect) {
    hole.Rect = rect;
    edge.Width = rect.Width + 4;
    edge.Height = rect.Height + 4;
    Place(edge, rect.X - 2, rect.Y - 2);
    size.Text = rect.Width + " × " + rect.Height;
    Place(size, rect.X, Math.Max(0, rect.Y - 31 * scale));
    edge.Visibility = size.Visibility = Visibility.Visible;
  }

  void UpdateTools() {
    foreach (string mode in modes) {
      ((Button)toolbar.FindName(mode)).Background = mode == art.Mode
        ? new SolidColorBrush(Color.FromRgb(66, 90, 120)) : Brushes.Transparent;
    }
    ((Ellipse)toolbar.FindName("Swatch")).Fill = art.Ink;
    var dot = (Ellipse)toolbar.FindName("Dot");
    dot.Width = dot.Height = art.Weight + 2;
    ((Button)toolbar.FindName("Undo")).IsEnabled = art.CanUndo;
    ((Button)toolbar.FindName("Redo")).IsEnabled = art.CanRedo;
  }

  // 优先贴选区右下角，空间不足时上翻，限制在松手所在的显示器内。
  void ShowTools(Drawing.Rectangle monitor) {
    UpdateTools();
    toolbar.MaxWidth = Math.Max(1, monitor.Width / scale - 16);
    toolbar.Visibility = Visibility.Visible;
    toolbar.Measure(new Size(monitor.Width, monitor.Height));
    double w = toolbar.DesiredSize.Width;
    double h = toolbar.DesiredSize.Height;
    double left = monitor.X - desktop.X;
    double top = monitor.Y - desktop.Y;
    double x = Math.Min(area.Right - w, left + monitor.Width - w);
    double y = area.Bottom + 8;
    if (y + h > top + monitor.Height) {
      y = area.Top - h - 8;
    }
    Place(toolbar, Math.Max(left, x), Math.Max(top, Math.Min(y, top + monitor.Height - h)));
  }

  // 等待透明孔洞和隐藏的工具栏提交给合成器，再只复制当前选区。
  BitmapSource ReadArea() {
    using (var bitmap = new Drawing.Bitmap((int)area.Width, (int)area.Height, Drawing.Imaging.PixelFormat.Format24bppRgb))
    using (var graphics = Drawing.Graphics.FromImage(bitmap)) {
      DwmFlush();
      var origin = new Drawing.Point(desktop.Left + (int)area.X, desktop.Top + (int)area.Y);
      graphics.CopyFromScreen(origin, Drawing.Point.Empty, bitmap.Size);
      IntPtr handle = bitmap.GetHbitmap();
      try {
        var image = Imaging.CreateBitmapSourceFromHBitmap(
          handle, IntPtr.Zero, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
        image.Freeze();
        return image;
      } finally {
        DeleteObject(handle);
      }
    }
  }

  // 重新调整范围时移除原底图，避免把旧图、标签和笔迹再次截入图片。
  void FreezeArea(Rect next) {
    Vector offset = area.IsEmpty ? new Vector() : area.TopLeft - next.TopLeft;
    area = next;
    loading = true;
    BoundsFor(area);
    size.Visibility = art.Visibility = toolbar.Visibility = Visibility.Collapsed;
    Dispatcher.BeginInvoke(DispatcherPriority.ContextIdle, new Action(() => {
      try {
        if (!IsVisible) {
          return;
        }
        art.LoadPhoto(ReadArea(), area, offset);
      } finally {
        loading = false;
        surface.ReleaseMouseCapture();
      }
      ShowTools(Forms.Screen.FromPoint(Forms.Cursor.Position).Bounds);
      if (confirmWhenReady) {
        confirmWhenReady = false;
        Command("Done");
      }
    }));
  }

  // 完成按钮、回车和移动模式下的双击都走同一个出口。取消永远不写管道。
  void Complete() {
    var encoder = new PngBitmapEncoder();
    encoder.Frames.Add(BitmapFrame.Create(art.Flatten()));
    using (var png = new MemoryStream()) {
      encoder.Save(png);
      if (png.Length > 4 * 1024 * 1024) {
        size.Text = "超过 4 MB，请重选较小区域";
        Place(size, area.X, Math.Max(0, area.Y - 31 * scale));
        size.Visibility = Visibility.Visible;
        return;
      }
      result = png.ToArray();
    }

    int parent;
    if (int.TryParse(Environment.GetEnvironmentVariable("ARC_PARENT_PID"), out parent) && parent > 0) {
      AllowSetForegroundWindow(parent);
    }
    Close();
  }

  void Command(string name) {
    if (name == "Cancel") {
      Close();
      return;
    }
    if (area.IsEmpty || loading || start.HasValue) {
      return;
    }
    if (name == "Again") {
      Reset();
    } else if (name == "Done") {
      Complete();
    } else {
      art.Tool(name);
      UpdateTools();
    }
  }

  protected override void OnPreviewKeyDown(KeyEventArgs e) {
    base.OnPreviewKeyDown(e);
    if (e.Key == Key.Escape) {
      e.Handled = true;
      Close();
      return;
    }
    if (e.Key == Key.Return) {
      e.Handled = true;
      if (!e.IsRepeat && !start.HasValue && !area.IsEmpty) {
        confirming = true;
      }
      return;
    }
    string name;
    if (keys.TryGetValue(e.Key, out name)) {
      e.Handled = true;
      if ((e.Key != Key.Z && e.Key != Key.Y) || Keyboard.Modifiers == ModifierKeys.Control) {
        Command(name);
      }
    }
  }

  // 等确认键松开再把焦点交回聊天框，避免长按 Enter 连带发送附件。
  protected override void OnPreviewKeyUp(KeyEventArgs e) {
    base.OnPreviewKeyUp(e);
    if (e.Key == Key.Return && confirming) {
      e.Handled = true;
      confirming = false;
      // 快速确认可能早于合成器提交。等这一帧冻结后再执行，不重复读取屏幕。
      if (loading) {
        confirmWhenReady = true;
      } else {
        Command("Done");
      }
    }
  }

  static Point Position(MouseEventArgs e, Canvas canvas) {
    Point p = e.GetPosition(canvas);
    return new Point(Math.Round(Math.Max(0, Math.Min(canvas.Width, p.X))),
      Math.Round(Math.Max(0, Math.Min(canvas.Height, p.Y))));
  }

  // 只在边框附近显示缩放光标，小选区也保留中心的移动和双击区域。
  string Hit(Point p) {
    Rect outer = area;
    outer.Inflate(8, 8);
    if (!outer.Contains(p)) {
      return "";
    }
    double x = Math.Min(8, area.Width / 4);
    double y = Math.Min(8, area.Height / 4);
    string vertical = p.Y < area.Top + y ? "n" : p.Y > area.Bottom - y ? "s" : "";
    string horizontal = p.X < area.Left + x ? "w" : p.X > area.Right - x ? "e" : "";
    return vertical == "" && horizontal == "" ? "in" : vertical + horizontal;
  }

  static Cursor CursorFor(string hit) {
    switch (hit) {
      case "nw": case "se": return Cursors.SizeNWSE;
      case "ne": case "sw": return Cursors.SizeNESW;
      case "n": case "s": return Cursors.SizeNS;
      case "e": case "w": return Cursors.SizeWE;
      case "in": return Cursors.SizeAll;
      default: return Cursors.Cross;
    }
  }

  // 以按下时的矩形为基准，拖动时不读取桌面。
  Rect DragRect(Point p) {
    if (area.IsEmpty) {
      return new Rect(start.Value, p);
    }
    Vector d = p - start.Value;
    if (zone == "in") {
      double x = Math.Max(0, Math.Min(area.X + d.X, desktop.Width - area.Width));
      double y = Math.Max(0, Math.Min(area.Y + d.Y, desktop.Height - area.Height));
      return new Rect(new Point(x, y), area.Size);
    }
    double left = zone.Contains("w") ? Math.Max(0, Math.Min(area.Left + d.X, area.Right - 3)) : area.Left;
    double top = zone.Contains("n") ? Math.Max(0, Math.Min(area.Top + d.Y, area.Bottom - 3)) : area.Top;
    double right = zone.Contains("e") ? Math.Min(desktop.Width, Math.Max(area.Right + d.X, left + 3)) : area.Right;
    double bottom = zone.Contains("s") ? Math.Min(desktop.Height, Math.Max(area.Bottom + d.Y, top + 3)) : area.Bottom;
    return new Rect(left, top, right - left, bottom - top);
  }

  void Begin(object sender, MouseButtonEventArgs e) {
    if (loading || toolbar.IsMouseOver || start.HasValue) {
      return;
    }
    Point p = Position(e, surface);
    if (area.IsEmpty) {
      start = p;
    } else if (art.Mode == "Move") {
      zone = Hit(p);
      if (zone == "") {
        return;
      }
      if (zone == "in" && e.ClickCount == 2) {
        Command("Done");
        return;
      }
      start = p;
    } else {
      if (!area.Contains(p)) {
        return;
      }
      start = p;
      art.BeginMark(Position(e, art));
    }
    surface.CaptureMouse();
  }

  void Drag(object sender, MouseEventArgs e) {
    if (loading) {
      return;
    }
    Point p = Position(e, surface);
    if (!start.HasValue) {
      Cursor = !area.IsEmpty && art.Mode == "Move" ? CursorFor(Hit(p)) : Cursors.Cross;
      return;
    }
    if (art.Drawing) {
      art.UpdateMark(Position(e, art));
      return;
    }
    Rect rect = DragRect(p);
    BoundsFor(rect);
    if (!area.IsEmpty && rect != area) {
      toolbar.Visibility = Visibility.Collapsed;
      if (zone == "in") {
        Place(art, rect.X, rect.Y);
      } else {
        art.Visibility = Visibility.Collapsed;
      }
    }
  }

  void Release(object sender, MouseButtonEventArgs e) {
    if (!start.HasValue || loading) {
      return;
    }
    if (art.Drawing) {
      art.EndMark(Position(e, art));
      start = null;
      surface.ReleaseMouseCapture();
      UpdateTools();
      return;
    }

    Rect next = DragRect(Position(e, surface));
    start = null;
    bool invalid = next.Width < 3 || next.Height < 3 || next.Width * next.Height > 12000000;
    if (!invalid && next != area) {
      FreezeArea(next);
      return;
    }

    // 单击和无效缩放都保留冻结帧，双击确认时不会重新取图。
    surface.ReleaseMouseCapture();
    if (area.IsEmpty) {
      Reset();
      size.Text = "请重新框选，最多 1200 万像素";
      Place(size, next.X, Math.Max(0, next.Y - 31 * scale));
      size.Visibility = Visibility.Visible;
    } else {
      BoundsFor(area);
      size.Visibility = Visibility.Collapsed;
      Place(art, area.X, area.Y);
      art.Visibility = Visibility.Visible;
      ShowTools(Forms.Screen.FromPoint(Forms.Cursor.Position).Bounds);
    }
  }
}
