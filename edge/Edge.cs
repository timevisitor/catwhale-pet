// Transparent desktop companion. The host owns the tray, single-instance lock and game mode.
// Invoke: CatWhaleEdge.exe <host PID> head|bow <profile>. One ready line after first successful composite.
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Linq;
using System.IO;
[assembly: System.Reflection.AssemblyTitle("猫鲸 · 贴边爬行")]
class Edge : Form
{
    readonly bool bow;
    readonly string prefs;
    readonly int ownId = Process.GetCurrentProcess().Id;
    readonly int[] rates = { 45, 105, 200, 360 }, sizes = { 60, 88, 120, 160 };
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    Dictionary<IntPtr, Rectangle> surfaces = new Dictionary<IntPtr, Rectangle>();
    IntPtr previousSurface;
    double nextOrderCheck;
    [DllImport("user32")] static extern int GetWindowLong(IntPtr h, int n);
    [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    delegate bool Callback(IntPtr h, IntPtr p);
    [DllImport("user32")] static extern bool EnumWindows(Callback f, IntPtr p);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h, int n, out Rectangle r, int size);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h, int n, out int r, int size);
    [DllImport("gdi32")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32")] static extern IntPtr SelectObject(IntPtr dc, IntPtr b);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr b);
    [DllImport("gdi32")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("user32")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr target, ref Point dst, ref Size size, IntPtr dc, ref Point src, int key, ref int blend, int flags);
    protected override CreateParams CreateParams
    {
        get
        {
            var c = base.CreateParams;
            c.ExStyle |= 0x8080080;
            return c;
        }
    }
    protected override bool ShowWithoutActivation
    {
        get
        {
            return true;
        }
    }
    class Seg
    {
        public Point a, b; public double len, ang; public Seg(Point p, Point q)
        {
            a = p;
            b = q;
            len = Math.Abs(p.X - q.X) + Math.Abs(p.Y - q.Y);
            ang = Math.Atan2(q.Y - p.Y, q.X - p.X) * 180 / Math.PI;
        }
        public double X(double t)
        {
            return a.X + (b.X - a.X) * t / len;
        }
        public double Y(double t)
        {
            return a.Y + (b.Y - a.Y) * t / len;
        }
    }
    // Directed boundary of the free-space cells, free space on the left.
    static List<Seg> Trace(Rectangle area, List<Rectangle> blocks)
    {
        var xs = blocks.SelectMany(r => new[] { r.Left, r.Right }).Concat(new[] { area.Left, area.Right }).Distinct().OrderBy(i => i).ToArray();
        var ys = blocks.SelectMany(r => new[] { r.Top, r.Bottom }).Concat(new[] { area.Top, area.Bottom }).Distinct().OrderBy(i => i).ToArray();
        var free = new bool[xs.Length + 1, ys.Length + 1];
        var list = new List<Seg>();
        for (int i = 1; i < xs.Length; i++)
            for (int j = 1; j < ys.Length; j++)
                free[i, j] = !blocks.Any(r => r.Contains(xs[i - 1], ys[j - 1]));
        for (int i = 1; i < xs.Length; i++)
            for (int j = 1; j < ys.Length; j++)
                if (free[i, j])
                {
                    var a = new Point(xs[i - 1], ys[j - 1]);
                    var b = new Point(xs[i], a.Y);
                    var c = new Point(b.X, ys[j]);
                    var d = new Point(a.X, c.Y);
                    if (!free[i, j - 1])
                        list.Add(new Seg(b, a));
                    if (!free[i + 1, j])
                        list.Add(new Seg(c, b));
                    if (!free[i, j + 1])
                        list.Add(new Seg(d, c));
                    if (!free[i - 1, j])
                        list.Add(new Seg(a, d));
                }
        return list;
    }
    List<Seg> path; Seg seg; double x, y, pos, angle, vel, elapsed, last, scan, squish; int dir = -1, r = 44, speed = 105, mode = 1; bool drag, pause, fall, ready; Point down; Rectangle work; Process parent; Bitmap atlas; Stopwatch clock = Stopwatch.StartNew(); Timer timer = new Timer(); IntPtr focus; Dictionary<IntPtr, Rectangle> old = new Dictionary<IntPtr, Rectangle>();
    double Snap(double u, double v)
    {
        var previous = seg;
        double best = double.MaxValue;
        foreach (var s in path)
        {
            double t = Math.Max(0, Math.Min(s.len, ((u - s.a.X) * (s.b.X - s.a.X) + (v - s.a.Y) * (s.b.Y - s.a.Y)) / s.len));
            double d = Math.Pow(s.X(t) - u, 2) + Math.Pow(s.Y(t) - v, 2) + (previous != null && previous.ang != s.ang ? 1 : 0);
            if (d < best)
            {
                best = d;
                seg = s;
                pos = t;
            }
        }
        return Math.Sqrt(best);
    }
    void Scan(bool initial)
    {
        work = Screen.FromPoint(new Point((int)x, (int)y)).WorkingArea;
        var a = work;
        int margin = Math.Max(0, Math.Min(r, (Math.Min(work.Width, work.Height) - 2) / 2));
        a.Inflate(-margin, -margin);
        if (a.Width <= 0 || a.Height <= 0)
            throw new InvalidOperationException("No working area");
        var blocks = new Dictionary<IntPtr, Rectangle>();
        var frames = new Dictionary<IntPtr, Rectangle>();
        var fg = GetForegroundWindow();
        int pid;
        GetWindowThreadProcessId(fg, out pid);
        if (pid != parent.Id && pid != ownId)
            focus = fg;
        else if (focus == IntPtr.Zero)
            EnumWindows(delegate (IntPtr z, IntPtr unused)
            {
                int id;
                GetWindowThreadProcessId(z, out id);
                if (id == parent.Id || id == ownId || !IsWindowVisible(z) || IsIconic(z) || (GetWindowLong(z, -20) & 0xA0) != 0)
                    return true;
                focus = z;
                return false;
            }, IntPtr.Zero);
        if (mode == 1 && !drag && !fall && old.Count > 0 && !old.ContainsKey(focus) && !IsIconic(old.Keys.First()) && IsWindowVisible(old.Keys.First()))
            initial = true;
        if (mode != 2)
            EnumWindows(delegate (IntPtr h, IntPtr z)
            {
                int id, cloak;
                Rectangle b;
                GetWindowThreadProcessId(h, out id);
                if (id == ownId || id == parent.Id || !IsWindowVisible(h) || IsIconic(h) || (GetWindowLong(h, -20) & 0xA0) != 0 || (mode == 1 && h != focus))
                    return true;
                if (DwmGetWindowAttribute(h, 14, out cloak, 4) == 0 && cloak != 0)
                    return true;
                if (DwmGetWindowAttribute(h, 9, out b, 16) != 0)
                    return true;
                b = Rectangle.FromLTRB(b.X, b.Y, b.Width, b.Height);
                if (!b.IntersectsWith(work) || b.Width < 120 || b.Height < 72)
                    return true;
                if (IsZoomed(h) || b.Contains(work))
                    return false;
                // Keep the real DWM frame as well as the expanded collision geometry.
                var frame = b;
                b.Inflate(r, r);
                b.Intersect(a);
                if (b.Width > 0 && b.Height > 0)
                {
                    blocks[h] = b;
                    frames[h] = frame;
                }
                return blocks.Count < 32;
            }, IntPtr.Zero);
        if (mode == 1 && !drag && !fall && old.Count == 0 && blocks.Count > 0)
            initial = true;
        surfaces = frames;
        if (!initial && old.Count == blocks.Count && blocks.All(k => old.ContainsKey(k.Key) && old[k.Key] == k.Value) && a == lastArea)
            return;
        lastArea = a;
        path = Trace(a, blocks.Values.ToList());
        if (path.Count == 0)
            path = Trace(a, new List<Rectangle>());
        // Translate the contact point with its host window before snapping to the new boundary.
        if (!initial && !fall && !drag && seg != null)
            foreach (var kv in old)
            {
                var b = kv.Value;
                Rectangle q;
                if (!blocks.TryGetValue(kv.Key, out q) || b == q)
                    continue;
                if (seg.ang == 0 && y == b.Top && x >= b.Left && x <= b.Right)
                {
                    y = q.Top;
                    x += q.Left - b.Left;
                    break;
                }
                if (Math.Abs(seg.ang) == 180 && y == b.Bottom && x >= b.Left && x <= b.Right)
                {
                    y = q.Bottom;
                    x += q.Left - b.Left;
                    break;
                }
                if (Math.Abs(seg.ang) == 90 && y >= b.Top && y <= b.Bottom && x == (seg.ang > 0 ? b.Right : b.Left))
                {
                    x = seg.ang > 0 ? q.Right : q.Left;
                    y += q.Top - b.Top;
                    break;
                }
            }
        old = blocks;
        if (initial)
        {
            var top = path.Where(s => s.ang == 0 && s.a.Y < a.Bottom).OrderByDescending(s => s.len).FirstOrDefault();
            if (top != null)
            {
                x = top.X(top.len / 2);
                y = top.a.Y;
            }
        }
        if (!drag && !fall)
        {
            double d = Snap(x, y);
            if (!initial && d > r * 1.3 && y < a.Bottom && x >= a.Left && x <= a.Right && y >= a.Top && !blocks.Values.Any(b => b.Contains((int)x, (int)y)))
            {
                fall = true;
                vel = 0;
            }
            else
            {
                x = seg.X(pos);
                y = seg.Y(pos);
                angle = seg.ang;
            }
        }
    }
    Rectangle lastArea;
    double reveal, corner, hold;
    void MoveOn(double dist)
    {
        pos += dir * dist;
        while (pos > seg.len || pos < 0)
        {
            bool f = pos > seg.len;
            double extra = f ? pos - seg.len : -pos;
            var s = path.First(t => f ? t.a == seg.b : t.b == seg.a);
            if (s.ang != seg.ang)
                corner = .39;
            seg = s;
            pos = f ? extra : s.len - extra;
        }
        x = seg.X(pos);
        y = seg.Y(pos);
    }
    void Tick()
    {
        double now = clock.Elapsed.TotalSeconds, dt = Math.Min(.06, now - last);
        last = now;
        if (now > scan)
        {
            if (parent.HasExited)
            {
                Close();
                return;
            }
            scan = now + .12;
            if (!drag)
                Scan(false);
            if (pause && !drag && !fall)
                Draw();
        }
        if (pause && !drag && !fall && squish == 0 && reveal < .002 && corner <= 0)
            return;
        if (drag)
        {
            hold += dt;
            if (Math.Abs(Cursor.Position.X - down.X) + Math.Abs(Cursor.Position.Y - down.Y) > 4)
            {
                x = Cursor.Position.X;
                y = Cursor.Position.Y;
            }
        }
        else if (fall)
        {
            double floor = path.Where(s => s.ang == 0 && s.a.X <= x && s.b.X >= x && s.a.Y >= y).Select(s => (double)s.a.Y).DefaultIfEmpty(lastArea.Bottom).Min();
            vel += 1800 * dt;
            y += vel * dt;
            if (y >= floor)
            {
                y = floor;
                Snap(x, y);
                fall = false;
                squish = .32;
                angle = seg.ang;
            }
        }
        else if (!pause)
        {
            elapsed += dt;
            MoveOn(dt * speed * (1 + .38 * Math.Sin(elapsed * 12.566)));
        }
        corner = Math.Max(0, corner - dt);
        bool lifted = IsLifted();
        double goal = (bow && corner > .15) || lifted || fall ? 1 : 0;
        reveal += Math.Sign(goal - reveal) * Math.Min(Math.Abs(goal - reveal), dt * (goal > reveal ? 9 : 5));
        if (lifted || fall)
        {
            elapsed += dt;
            angle = (angle + 720) % 360;
            angle += Math.Max(-dt * 760, Math.Min(dt * 760, ((900 - angle) % 360) - 180));
        }
        if (!drag && !fall)
        {
            angle = (angle % 360 + 360) % 360;
            double delta = ((seg.ang - angle + 900) % 360) - 180;
            angle += Math.Max(-dt * 600, Math.Min(dt * 600, delta));
        }
        squish = Math.Max(0, squish - dt);
        Draw();
    }
    bool IsLifted()
    {
        if (!drag) return false;
        var cursor = Cursor.Position;
        return hold > .09 || Math.Abs(cursor.X - down.X) + Math.Abs(cursor.Y - down.Y) > 4;
    }
    // Rectilinear collision paths have square corners. Project the contact onto the
    // original window and orbit its corner, so the whole drawing rolls around it.
    // Never rotate a flat chin cut; the actual foreground window is the occluder.
    IntPtr Contact(ref double px, ref double py, ref double rotation)
    {
        if (IsLifted() || fall || mode == 2 || seg == null) return IntPtr.Zero;
        foreach (var pair in surfaces)
        {
            var block = old[pair.Key];
            bool onSide = seg.ang == 0 ? y == block.Top : Math.Abs(seg.ang) == 180 ? y == block.Bottom :
                          seg.ang > 0 ? x == block.Right : x == block.Left;
            if (!onSide || x < block.Left || x > block.Right || y < block.Top || y > block.Bottom) continue;
            var frame = pair.Value;
            double tx = Math.Max(frame.Left, Math.Min(frame.Right, x));
            double ty = Math.Max(frame.Top, Math.Min(frame.Bottom, y));
            double dx = x - tx, dy = y - ty;
            double dist = Math.Sqrt(dx * dx + dy * dy);
            if (dist < .5 || dist > 1.42 * r) continue;
            double radius = r / dist;
            px = tx + dx * radius;
            py = ty + dy * radius;
            rotation = Math.Atan2(dx, -dy) * 180 / Math.PI;
            return pair.Key;
        }
        return IntPtr.Zero;
    }

    // Only move our own layered window. Never focus, resize, reparent or modify other apps.
    bool PositionBehind(IntPtr target)
    {
        const uint noMoveOrActivate = 0x213; // NOMOVE | NOSIZE | NOACTIVATE | NOOWNERZORDER
        var top = new IntPtr(-1);
        var normal = new IntPtr(-2);
        double now = clock.Elapsed.TotalSeconds;
        if (previousSurface == target && now < nextOrderCheck) return target != IntPtr.Zero;
        nextOrderCheck = now + .12;
        bool wasAttached = previousSurface != IntPtr.Zero;
        previousSurface = target;
        bool isTop = (GetWindowLong(Handle, -20) & 8) != 0;
        if (target == IntPtr.Zero)
        {
            if (wasAttached || !isTop) SetWindowPos(Handle, top, 0, 0, 0, 0, noMoveOrActivate);
            return false;
        }
        bool targetTop = (GetWindowLong(target, -20) & 8) != 0;
        if (isTop != targetTop) SetWindowPos(Handle, targetTop ? top : normal, 0, 0, 0, 0, noMoveOrActivate);
        if (GetWindow(Handle, 3) != target && !SetWindowPos(Handle, target, 0, 0, 0, 0, noMoveOrActivate))
        {
            previousSurface = IntPtr.Zero;
            return false;
        }
        return true;
    }

    void Draw()
    {
        double px = x, py = y, rotation = angle;
        IntPtr target = Contact(ref px, ref py, ref rotation);
        bool attached = PositionBehind(target);
        if (attached) angle = rotation;
        int n = r * 7;
        using (var b = new Bitmap(n, n, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
        {
            using (var g = Graphics.FromImage(b))
            {
                g.TranslateTransform(n / 2, n / 2);
                g.RotateTransform((float)rotation);
                float pulse = (float)(.045 * Math.Sin(elapsed * 12.566) + squish * Math.Sin(squish * 19.63));
                g.ScaleTransform(-dir * (1 + pulse), 1);
                float h = r * 2 * (1 - pulse);
                int i = (int)((elapsed * 24) % 24);
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
                float show = (float)(reveal * reveal * (3 - 2 * reveal));
                // The two sheets now have closed silhouettes, including hair tips and chin.
                // On window edges use the entire cell at constant scale. At the desktop
                // perimeter use the work-area edge, not a rotating source rectangle.
                float srcH = 254;
                float extra = h * (srcH - 180) / 180f;
                // Reveal the bow on approach and tuck it back in on departure.
                // Use the actual contact normal, not a timer after the turn. This works
                // in either direction and at any selected walking speed.
                double bend = Math.Sin(2 * rotation * Math.PI / 180);
                float peek = bow ? .84f * (float)(bend * bend) : 0;
                float lift = attached ? peek : (IsLifted() || fall) ? .56f : show;
                var dest = new RectangleF(-r * 1.4f, r - h - extra * lift, r * 2.8f, h + extra);
                if (!attached && !IsLifted() && !fall)
                {
                    // Use a screen-aligned matte, not a diagonal cut on the drawing.
                    g.ResetTransform();
                    g.SetClip(new Rectangle(work.Left - (int)Math.Round(px) + n / 2, work.Top - (int)Math.Round(py) + n / 2, work.Width, work.Height));
                    g.TranslateTransform(n / 2, n / 2);
                    g.RotateTransform((float)rotation);
                    g.ScaleTransform(-dir * (1 + pulse), 1);
                }
                g.DrawImage(atlas, dest, new RectangleF(i % 6 * 256 + 1, i / 6 * 256 + 1, 254, srcH), GraphicsUnit.Pixel);
            }
            IntPtr dc = CreateCompatibleDC(IntPtr.Zero), bmp = b.GetHbitmap(Color.FromArgb(0)), prev = SelectObject(dc, bmp);
            var p = new Point((int)Math.Round(px) - n / 2, (int)Math.Round(py) - n / 2);
            var size = b.Size;
            var src = Point.Empty;
            int blend = 0x1ff0000;
            bool ok = UpdateLayeredWindow(Handle, IntPtr.Zero, ref p, ref size, dc, ref src, 0, ref blend, 2);
            SelectObject(dc, prev);
            DeleteObject(bmp);
            DeleteDC(dc);
            if (!ok)
            {
                Environment.ExitCode = 3;
                Close();
                return;
            }
            if (!ready)
            {
                Console.WriteLine("ready");
                Console.Out.Flush();
                ready = true;
            }
        }
    }
    void LoadPrefs()
    {
        try
        {
            if (!File.Exists(prefs) || new FileInfo(prefs).Length > 128)
                return;
            var a = File.ReadAllText(prefs).Trim().Split(' ');
            int m, v, d;
            if (a.Length == 3 && int.TryParse(a[0], out m) && m >= 0 && m < 3 && int.TryParse(a[1], out v) && rates.Contains(v) && int.TryParse(a[2], out d) && sizes.Contains(d))
            {
                mode = m;
                speed = v;
                r = d / 2;
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
    void SavePrefs()
    {
        string tmp = prefs + "." + ownId + ".tmp";
        try
        {
            File.WriteAllText(tmp, mode + " " + speed + " " + r * 2);
            if (File.Exists(prefs))
                File.Replace(tmp, prefs, null);
            else
                File.Move(tmp, prefs);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        finally { try { File.Delete(tmp); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    }
    void AddChoices(ContextMenuStrip menu, string label, string[] choices, Func<int> selected, Action<int> change)
    {
        var group = new ToolStripMenuItem(label);
        menu.Items.Add(group);
        for (int i = 0; i < choices.Length; i++)
        {
            int k = i;
            group.DropDownItems.Add(choices[k], null, (o, e) => { change(k); SavePrefs(); });
        }
        group.DropDownOpening += (o, e) =>
        {
            for (int i = 0; i < choices.Length; i++)
                ((ToolStripMenuItem)group.DropDownItems[i]).Checked = i == selected();
        };
    }
    void ConfigureMenu()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add(bow ? "贴边爬行 · 领结" : "贴边爬行 · 纯探头").Enabled = false;
        menu.Items.Add("掉头", null, (o, e) => dir = -dir);
        var toggle = new ToolStripMenuItem("暂停");
        toggle.Click += (o, e) => { pause = !pause; toggle.Text = pause ? "继续" : "暂停"; };
        menu.Items.Add(toggle);
        AddChoices(menu, "爬行范围", new[] { "多窗口轮廓", "前台窗口", "仅屏幕四边" }, () => mode, k => { mode = k; Scan(true); });
        AddChoices(menu, "速度", rates.Select(v => v + " px/s").ToArray(), () => Array.IndexOf(rates, speed), k => speed = rates[k]);
        AddChoices(menu, "大小", sizes.Select(v => v + " px").ToArray(), () => Array.IndexOf(sizes, 2 * r), k => { r = sizes[k] / 2; Scan(true); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("返回普通桌宠", null, (o, e) => Close());
        ContextMenuStrip = menu;
    }
    Edge(Process host, bool withBow, string profile)
    {
        parent = host;
        bow = withBow;
        prefs = Path.Combine(profile, "edge.ini");
        LoadPrefs();
        atlas = new Bitmap(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, bow ? "bow.png" : "head.png"));
        if (atlas.Width != 1536 || atlas.Height != 1024)
            throw new InvalidDataException("Invalid atlas");
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(-3000, -3000, 1, 1);
        Text = "猫鲸 · 贴边爬行 · " + (bow ? "领结" : "纯探头");
        // Optional fixed start monitor (device name); dragging still works across monitors.
        string device = Environment.GetEnvironmentVariable("CATWHALE_EDGE_MONITOR");
        var monitor = Screen.AllScreens.FirstOrDefault(s => s.DeviceName == device) ?? Screen.FromPoint(Cursor.Position);
        var a = monitor.WorkingArea;
        x = a.Left + a.Width * .65;
        y = a.Bottom - r;
        ConfigureMenu();
        MouseDown += (o, e) => { if (e.Button == MouseButtons.Left) { hold = 0; down = Cursor.Position; Capture = true; drag = true; fall = false; } };
        MouseUp += (o, e) => { if (drag && e.Button == MouseButtons.Left) ReleasePet(); };
        MouseCaptureChanged += (o, e) => { if (drag && !Capture) ReleasePet(); };
        Shown += (o, e) => { Scan(true); Draw(); if (!ready) return; timer.Interval = 16; timer.Tick += (s, t) => Tick(); timer.Start(); };
        FormClosed += (o, e) => { timer.Stop(); timer.Dispose(); atlas.Dispose(); };
    }
    void ReleasePet()
    {
        drag = false;
        Capture = false;
        var p = Cursor.Position;
        if (Math.Abs(p.X - down.X) + Math.Abs(p.Y - down.Y) < 5)
        {
            if (hold < .25)
                dir = -dir;
            Scan(false);
            MoveOn(0);
            return;
        }
        x = p.X;
        y = p.Y;
        // Rebuild the path without snapping until we know whether the pet should fall.
        fall = true;
        Scan(false);
        double d = Snap(x, y);
        if (d > r * 1.3 && x >= lastArea.Left && x <= lastArea.Right && y < lastArea.Bottom && !old.Values.Any(b => b.Contains(p)))
        {
            vel = 0;
        }
        else
        {
            fall = false;
            MoveOn(0);
        }
    }
    [STAThread]
    static void Main(string[] args)
    {
        int pid;
        if (args.Length != 3 || !int.TryParse(args[0], out pid) || pid <= 0 || (args[1] != "head" && args[1] != "bow") || !Path.IsPathRooted(args[2]))
        {
            Environment.ExitCode = 2;
            return;
        }
        try
        {
            using (var host = Process.GetProcessById(pid))
            {
                if (host.HasExited)
                {
                    Environment.ExitCode = 2;
                    return;
                }
                SetProcessDpiAwarenessContext(new IntPtr(-4));
                Application.EnableVisualStyles();
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                using (var form = new Edge(host, args[1] == "bow", args[2]))
                    Application.Run(form);
            }
        }
        catch (Exception error) { Environment.ExitCode = 1; Console.Error.WriteLine(error.GetType().Name); }
    }
}
