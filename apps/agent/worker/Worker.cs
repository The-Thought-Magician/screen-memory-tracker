using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

namespace SmtWorker
{
  sealed class Monitor
  {
    public IntPtr Handle;
    public int Left, Top, Width, Height, Dpi;
    public bool Primary;
  }

  static class Native
  {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int size; public RECT monitor; public RECT work; public uint flags; }
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint size; public uint time; }
    delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", EntryPoint = "GetWindowTextLengthW")] static extern int GetWindowTextLength(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowTextW", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", EntryPoint = "GetUserObjectInformationW", SetLastError = true)] static extern bool GetUserObjectInformation(IntPtr handle, int index, byte[] info, uint length, out uint needed);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);

    public static void Aware()
    {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
      SetProcessDPIAware();
    }

    // False on the lock screen, on a UAC prompt, or when there is no interactive desktop.
    public static bool Interactive()
    {
      IntPtr h = OpenInputDesktop(0, false, 1);
      if (h == IntPtr.Zero) return false;
      try
      {
        byte[] name = new byte[256]; uint need;
        if (!GetUserObjectInformation(h, 2, name, (uint)name.Length, out need) || need < 2 || need > 256) return false;
        return Encoding.Unicode.GetString(name, 0, (int)need - 2) == "Default";
      }
      finally { CloseDesktop(h); }
    }

    // The primary monitor first, then the others from left to right: number 1 is the main one.
    public static List<Monitor> Monitors()
    {
      List<Monitor> list = new List<Monitor>();
      MonitorProc proc = delegate(IntPtr handle, IntPtr dc, IntPtr rect, IntPtr data)
      {
        MONITORINFO info = new MONITORINFO();
        info.size = Marshal.SizeOf(typeof(MONITORINFO));
        if (!GetMonitorInfo(handle, ref info)) return true;
        Monitor m = new Monitor();
        m.Handle = handle;
        m.Left = info.monitor.left; m.Top = info.monitor.top;
        m.Width = info.monitor.right - info.monitor.left; m.Height = info.monitor.bottom - info.monitor.top;
        m.Primary = (info.flags & 1) != 0;
        m.Dpi = 96;
        try { uint x, y; if (GetDpiForMonitor(handle, 0, out x, out y) == 0 && x > 0) m.Dpi = (int)x; } catch (DllNotFoundException) { } catch (EntryPointNotFoundException) { }
        list.Add(m);
        return true;
      };
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, proc, IntPtr.Zero);
      list.Sort(delegate(Monitor a, Monitor b)
      {
        if (a.Primary != b.Primary) return a.Primary ? -1 : 1;
        if (a.Left != b.Left) return a.Left.CompareTo(b.Left);
        return a.Top.CompareTo(b.Top);
      });
      return list;
    }

    public static int IdleSeconds()
    {
      LASTINPUTINFO info = new LASTINPUTINFO();
      info.size = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
      if (!GetLastInputInfo(ref info)) return 0;
      return (int)(unchecked((uint)Environment.TickCount - info.time) / 1000);
    }

    // The window in front: its monitor number (as Monitors numbers them), the program name and the title. Any part may be null.
    public static Dictionary<string, object> Foreground()
    {
      IntPtr window = GetForegroundWindow();
      if (window == IntPtr.Zero) return null;
      Dictionary<string, object> fg = new Dictionary<string, object>();
      fg["monitor"] = null; fg["app"] = null; fg["title"] = null;
      IntPtr at = MonitorFromWindow(window, 2);
      List<Monitor> all = Monitors();
      for (int i = 0; i < all.Count; i++) if (all[i].Handle == at) fg["monitor"] = i + 1;
      try
      {
        uint pid; GetWindowThreadProcessId(window, out pid);
        fg["app"] = Process.GetProcessById((int)pid).ProcessName + ".exe";
      }
      catch (Exception) { }
      int length = GetWindowTextLength(window);
      if (length > 0)
      {
        StringBuilder text = new StringBuilder(length + 1);
        if (GetWindowText(window, text, text.Capacity) > 0) fg["title"] = text.ToString();
      }
      return fg;
    }
  }

  static class Json
  {
    static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    public static string Write(object value) { return Serializer.Serialize(value); }
    public static object Read(string text) { return Serializer.DeserializeObject(text); }
    public static string Fail(string code) { return Write(new Dictionary<string, object> { { "ok", false }, { "code", code } }); }

    public static string Ok(Dictionary<string, object> fields)
    {
      Dictionary<string, object> all = new Dictionary<string, object> { { "ok", true } };
      foreach (KeyValuePair<string, object> pair in fields) all[pair.Key] = pair.Value;
      return Write(all);
    }
  }

  static class Shots
  {
    static byte[] Jpeg(Bitmap picture, int quality)
    {
      ImageCodecInfo codec = null;
      foreach (ImageCodecInfo candidate in ImageCodecInfo.GetImageEncoders())
        if (candidate.MimeType == "image/jpeg") { codec = candidate; break; }
      if (codec == null) return null;
      using (EncoderParameters parameters = new EncoderParameters(1))
      using (MemoryStream stream = new MemoryStream())
      {
        parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
        picture.Save(stream, codec, parameters);
        return stream.ToArray();
      }
    }

    public static string Monitors()
    {
      List<object> list = new List<object>();
      int id = 1;
      foreach (Monitor m in Native.Monitors())
      {
        Dictionary<string, object> item = new Dictionary<string, object>();
        item["id"] = id; item["left"] = m.Left; item["top"] = m.Top; item["width"] = m.Width; item["height"] = m.Height;
        item["primary"] = m.Primary; item["dpi"] = m.Dpi;
        list.Add(item);
        id++;
      }
      if (list.Count == 0) return Json.Fail("no_desktop");
      Dictionary<string, object> fields = new Dictionary<string, object>();
      fields["monitors"] = list;
      return Json.Ok(fields);
    }

    public static string State()
    {
      Dictionary<string, object> fields = new Dictionary<string, object>();
      bool locked = !Native.Interactive();
      fields["locked"] = locked;
      fields["idle_sec"] = Native.IdleSeconds();
      fields["tz_offset_min"] = (int)TimeZoneInfo.Local.GetUtcOffset(DateTime.UtcNow).TotalMinutes;
      fields["fg"] = locked ? null : Native.Foreground();
      return Json.Ok(fields);
    }

    public static string Capture(Dictionary<string, object> request)
    {
      Dictionary<string, object> fields = new Dictionary<string, object>();
      if (!Native.Interactive()) { fields["locked"] = true; return Json.Ok(fields); }
      object which, quality;
      request.TryGetValue("monitor", out which);
      request.TryGetValue("quality", out quality);
      List<Monitor> all = Native.Monitors();
      int number = which == null ? 1 : Convert.ToInt32(which);
      if (number < 1 || number > all.Count) return Json.Fail("no_monitor");
      int q = quality == null ? 90 : Math.Min(100, Math.Max(20, Convert.ToInt32(quality)));
      Monitor m = all[number - 1];
      using (Bitmap full = new Bitmap(m.Width, m.Height, PixelFormat.Format32bppRgb))
      {
        using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(m.Left, m.Top, 0, 0, full.Size);
        byte[] bytes = Jpeg(full, q);
        if (bytes == null) return Json.Fail("failed");
        fields["locked"] = false;
        fields["width"] = m.Width; fields["height"] = m.Height;
        fields["len"] = bytes.Length;
        fields["jpeg"] = Convert.ToBase64String(bytes);
        return Json.Ok(fields);
      }
    }
  }

  static class Program
  {
    public static string Handle(string line)
    {
      Dictionary<string, object> request;
      try { request = Json.Read(line) as Dictionary<string, object>; }
      catch (Exception) { return Json.Fail("bad_request"); }
      if (request == null) return Json.Fail("bad_request");
      try
      {
        object op;
        request.TryGetValue("op", out op);
        switch (op as string)
        {
          case "ping": return Json.Ok(new Dictionary<string, object>());
          case "monitors": return Shots.Monitors();
          case "state": return Shots.State();
          case "capture": return Shots.Capture(request);
          default: return Json.Fail("bad_request");
        }
      }
      catch (Exception) { return Json.Fail("failed"); }
    }

    static int SelfTest()
    {
      List<string> failures = new List<string>();
      if (Handle("{\"op\":\"ping\"}") != "{\"ok\":true}") failures.Add("ping");
      if (Handle("nonsense") != "{\"ok\":false,\"code\":\"bad_request\"}") failures.Add("bad json");
      if (Handle("{\"op\":\"nothing\"}") != "{\"ok\":false,\"code\":\"bad_request\"}") failures.Add("unknown op");
      if (failures.Count > 0) { Console.WriteLine("self-test failed: " + string.Join(", ", failures.ToArray())); return 1; }
      Console.WriteLine("self-test ok");
      return 0;
    }

    static int Main(string[] args)
    {
      if (args.Length == 1 && args[0] == "--self-test") return SelfTest();
      Native.Aware();
      StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
      output.NewLine = "\n";
      output.AutoFlush = true;
      for (string line = input.ReadLine(); line != null; line = input.ReadLine())
      {
        if (line.Length == 0) continue;
        output.WriteLine(Handle(line));
      }
      return 0;
    }
  }
}
