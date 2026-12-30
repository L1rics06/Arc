using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;

// 只包含底图和笔迹。工具栏、选区框和尺寸标签始终在导出画布之外。
sealed class SelectionArt : Canvas {
  static readonly string[] Colors = { "#FF555B", "#FFCA42", "#51DAC1", "#49A9FF", "#FFFFFF", "#111318" };
  static readonly int[] Widths = { 3, 6, 10 };
  readonly Image photo = new Image { Stretch = Stretch.Fill };
  readonly Stack<Shape> redo = new Stack<Shape>();
  int color;
  int weight;
  Point start;
  Shape drawing;

  public string Mode { get; private set; }
  public bool Drawing { get { return drawing != null; } }
  public bool CanUndo { get { return Children.Count > 1; } }
  public bool CanRedo { get { return redo.Count > 0; } }
  public Brush Ink { get { return (Brush)new BrushConverter().ConvertFromString(Colors[color]); } }
  public int Weight { get { return Widths[weight]; } }

  public SelectionArt() {
    ClipToBounds = true;
    Reset();
  }

  // 重选后不允许通过重做找回上一块选区的笔迹。
  public void Reset() {
    Mode = "Move";
    drawing = null;
    redo.Clear();
    Children.Clear();
    photo.Source = null;
    Children.Add(photo);
    Visibility = Visibility.Collapsed;
  }

  public void Tool(string name) {
    switch (name) {
      case "Undo":
        if (CanUndo) {
          int last = Children.Count - 1;
          redo.Push((Shape)Children[last]);
          Children.RemoveAt(last);
        }
        break;
      case "Redo":
        if (CanRedo) {
          Children.Add(redo.Pop());
        }
        break;
      case "Color":
        color = (color + 1) % Colors.Length;
        break;
      case "Weight":
        weight = (weight + 1) % Widths.Length;
        break;
      default:
        Mode = name;
        break;
    }
  }

  // 移动或缩放选区后保持笔迹在屏幕原位，撤销栈中的笔迹也采用新原点。
  public void LoadPhoto(BitmapSource source, Rect area, Vector offset) {
    if (offset.X != 0 || offset.Y != 0) {
      foreach (UIElement child in Children) {
        if (child != photo) {
          Shift(child, offset);
        }
      }
      foreach (var mark in redo) {
        Shift(mark, offset);
      }
    }
    SetLeft(this, area.X);
    SetTop(this, area.Y);
    Width = photo.Width = area.Width;
    Height = photo.Height = area.Height;
    photo.Source = source;
    Visibility = Visibility.Visible;
  }

  static void Shift(UIElement mark, Vector offset) {
    SetLeft(mark, GetLeft(mark) + offset.X);
    SetTop(mark, GetTop(mark) + offset.Y);
  }

  // 实色遮挡会和底图一起合成为不透明像素。
  public void BeginMark(Point point) {
    start = point;
    switch (Mode) {
      case "Pen":
      case "Arrow":
        drawing = new Polyline();
        break;
      case "Oval":
        drawing = new Ellipse();
        break;
      default:
        drawing = new Rectangle();
        break;
    }
    drawing.Stroke = Ink;
    drawing.StrokeThickness = Weight;
    drawing.StrokeLineJoin = PenLineJoin.Round;
    drawing.StrokeStartLineCap = drawing.StrokeEndLineCap = PenLineCap.Round;
    if (Mode == "Cover") {
      drawing.Fill = drawing.Stroke = new SolidColorBrush(Color.FromRgb(17, 19, 24));
    }
    SetLeft(drawing, 0);
    SetTop(drawing, 0);
    Children.Add(drawing);
    UpdateMark(point);
  }

  public void UpdateMark(Point point) {
    if (Mode == "Pen") {
      ((Polyline)drawing).Points.Add(point);
    } else if (Mode == "Arrow") {
      var points = ((Polyline)drawing).Points;
      Vector delta = point - start;
      double angle = Math.Atan2(delta.Y, delta.X);
      double length = Math.Min(delta.Length / 2, 10 + Weight * 2);
      points.Clear();
      points.Add(start);
      points.Add(point);
      foreach (double offset in new[] { -0.48, 0.48 }) {
        points.Add(point - length * new Vector(Math.Cos(angle + offset), Math.Sin(angle + offset)));
        points.Add(point);
      }
    } else {
      Rect rect = new Rect(start, point);
      SetLeft(drawing, rect.X);
      SetTop(drawing, rect.Y);
      drawing.Width = rect.Width;
      drawing.Height = rect.Height;
    }
  }

  public void EndMark(Point point) {
    UpdateMark(point);
    if (start == point && Mode != "Pen") {
      Children.Remove(drawing);
    } else {
      redo.Clear();
    }
    drawing = null;
  }

  // 未标注时复用冻结帧，避免重新采样。标注层按物理像素合成，负屏坐标不参与导出。
  public BitmapSource Flatten() {
    if (!CanUndo) {
      return (BitmapSource)photo.Source;
    }
    UpdateLayout();
    var output = new RenderTargetBitmap((int)Width, (int)Height, 96, 96, PixelFormats.Pbgra32);
    var visual = new DrawingVisual();
    using (var context = visual.RenderOpen()) {
      var rect = new Rect(0, 0, Width, Height);
      var brush = new VisualBrush(this) { ViewboxUnits = BrushMappingMode.Absolute, Viewbox = rect };
      context.DrawRectangle(brush, null, rect);
    }
    output.Render(visual);
    return output;
  }
}
