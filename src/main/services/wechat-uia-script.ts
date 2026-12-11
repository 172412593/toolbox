/**
 * Persistent low-overhead Windows UI Automation watcher script for WeChat 4.x (Weixin.exe)
 * and WeChat 3.x (WeChat.exe).
 *
 * Strictly read-only Windows Accessibility (UIAutomationClient) + Win32 EnumWindows:
 * - Zero memory reading, zero DLL injection, zero hooking, zero database decryption.
 * - Detects:
 *   1. WeChat 4.x / 3.x Tray Message Popup window ("暂不处理" + avatar unread badge + sender name)
 *   2. WeChat Main Window unread session list items ("<sender> <N>条未读 <preview>")
 *   3. Taskbar tray button accessible label changes
 * - Emits UTF-8 JSON lines to stdout only when state changes, and terminates cleanly when parent exits.
 */
export function buildWechatUiaPowerShellScript(parentPid: number): string {
  const safeParentPid = Math.max(0, Math.floor(Number(parentPid) || 0))
  return String.raw`
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$csharp = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

public class ToolBoxWechatUiaProbe {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")]
  static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

  // Pure ASCII \uXXXX literals so Windows PowerShell 5.1 stdin codepage never corrupts Chinese tokens
  private const string KwWechat = "\u5fae\u4fe1";
  private const string KwChat = "\u804a\u5929";
  private const string KwUnread = "\u672a\u8bfb";
  private const string KwNewMsg = "\u65b0\u6d88\u606f";
  private const string KwIgnoreLater = "\u6682\u4e0d\u5904\u7406";
  private const string KwIgnoreAll = "\u5ffd\u7565\u5168\u90e8";

  private static readonly Regex UnreadItemRe = new Regex(
    "(\u672a\u8bfb|\u65b0\u6d88\u606f|\\[\\d+\u6761\\])",
    RegexOptions.Compiled
  );
  private static readonly Regex BadgeNumRe = new Regex(@"(\d{1,3})", RegexOptions.Compiled);

  public class ProbeSnapshot {
    public bool WechatRunning;
    public string ProcessName = "";
    public int WindowsFound;
    public bool HasMainWindow;
    public bool MainWindowVisible;
    public bool HasTrayPopup;
    public bool TrayPopupVisible;
    public List<string> TrayPopupTexts = new List<string>();
    public List<string> MainUnreadItems = new List<string>();
    public int TotalBadge = -1;
    public string TrayLabel = "";
  }

  private static List<string> CollectPopupTexts(IntPtr hWnd) {
    var result = new List<string>();
    try {
      var el = AutomationElement.FromHandle(hWnd);
      if (el == null) return result;
      var nodes = el.FindAll(TreeScope.Descendants, Condition.TrueCondition);
      int limit = Math.Min(nodes.Count, 90);
      for (int i = 0; i < limit; i++) {
        try {
          var node = nodes[i];
          string name = (node.Current.Name ?? "").Trim();
          if (name.Length == 0) continue;
          var ct = node.Current.ControlType;
          if (
            ct == ControlType.Text ||
            ct == ControlType.ListItem ||
            ct == ControlType.Button ||
            ct == ControlType.Hyperlink ||
            ct == ControlType.DataItem ||
            ct == ControlType.Custom ||
            ct == ControlType.Pane
          ) {
            result.Add(name);
          }
        } catch {}
      }
    } catch {}
    return result;
  }

  private static void ScanMainWindow(IntPtr hWnd, ProbeSnapshot snap) {
    try {
      var el = AutomationElement.FromHandle(hWnd);
      if (el == null) return;

      // Scan ListItem controls for unread conversation rows
      var listItemCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem);
      var listItems = el.FindAll(TreeScope.Descendants, listItemCond);
      int maxItems = Math.Min(listItems.Count, 80);
      for (int i = 0; i < maxItems; i++) {
        try {
          string name = (listItems[i].Current.Name ?? "").Trim();
          if (name.Length > 0 && UnreadItemRe.IsMatch(name)) {
            snap.MainUnreadItems.Add(name);
          }
        } catch {}
      }

      // Check sidebar chat button badge if available
      var btnCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
      var buttons = el.FindAll(TreeScope.Descendants, btnCond);
      int maxBtns = Math.Min(buttons.Count, 40);
      for (int i = 0; i < maxBtns; i++) {
        try {
          string name = (buttons[i].Current.Name ?? "").Trim();
          if (name.StartsWith(KwChat) && name.Length > 2) {
            var m = BadgeNumRe.Match(name);
            if (m.Success) {
              int n;
              if (int.TryParse(m.Groups[1].Value, out n) && n >= 0) {
                snap.TotalBadge = Math.Max(snap.TotalBadge, n);
              }
            }
          }
        } catch {}
      }
    } catch {}
  }

  private static string ReadTaskbarWechatLabel() {
    try {
      IntPtr trayHwnd = FindWindow("Shell_TrayWnd", null);
      if (trayHwnd == IntPtr.Zero) return "";
      var trayEl = AutomationElement.FromHandle(trayHwnd);
      if (trayEl == null) return "";
      var btnCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
      var btns = trayEl.FindAll(TreeScope.Descendants, btnCond);
      int limit = Math.Min(btns.Count, 60);
      for (int i = 0; i < limit; i++) {
        try {
          string name = (btns[i].Current.Name ?? "").Trim();
          if (name.Contains(KwWechat) || name.IndexOf("WeChat", StringComparison.OrdinalIgnoreCase) >= 0) {
            return name;
          }
        } catch {}
      }
    } catch {}
    return "";
  }

  public static ProbeSnapshot ScanOnce() {
    var snap = new ProbeSnapshot();
    var pidSet = new HashSet<int>();

    foreach (var pname in new[] { "Weixin", "WeChat" }) {
      try {
        var procs = Process.GetProcessesByName(pname);
        if (procs.Length > 0 && snap.ProcessName.Length == 0) {
          snap.ProcessName = pname;
        }
        foreach (var p in procs) {
          pidSet.Add(p.Id);
          p.Dispose();
        }
      } catch {}
    }

    if (pidSet.Count == 0) {
      return snap;
    }
    snap.WechatRunning = true;

    var mainCandidates = new List<Tuple<IntPtr, bool, int>>();
    var popupCandidates = new List<Tuple<IntPtr, bool, string>>();

    EnumWindows((hWnd, lParam) => {
      uint pidOut = 0;
      GetWindowThreadProcessId(hWnd, out pidOut);
      if (!pidSet.Contains((int)pidOut)) return true;

      snap.WindowsFound++;
      var clsSb = new StringBuilder(128);
      var titleSb = new StringBuilder(128);
      GetClassName(hWnd, clsSb, 128);
      GetWindowText(hWnd, titleSb, 128);
      string cls = clsSb.ToString();
      string title = titleSb.ToString();
      bool visible = IsWindowVisible(hWnd);
      bool iconic = IsIconic(hWnd);

      RECT rect;
      if (!GetWindowRect(hWnd, out rect)) return true;
      int w = rect.Right - rect.Left;
      int h = rect.Bottom - rect.Top;

      // Candidate 1: WeChat Main Window (normal or minimized)
      bool matchesMainIdentity =
        title == KwWechat ||
        title == "WeChat" ||
        cls.IndexOf("WeChatMainWndForPC", StringComparison.OrdinalIgnoreCase) >= 0 ||
        cls.IndexOf("QWindowIcon", StringComparison.OrdinalIgnoreCase) >= 0 ||
        cls.IndexOf("mmui", StringComparison.OrdinalIgnoreCase) >= 0;

      bool looksMain =
        matchesMainIdentity &&
        ((w >= 480 && h >= 360) || (iconic && (title == KwWechat || title == "WeChat" || cls.IndexOf("MainWnd", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("MainWindow", StringComparison.OrdinalIgnoreCase) >= 0)));

      if (looksMain) {
        mainCandidates.Add(Tuple.Create(hWnd, visible && !iconic, Math.Max(0, w * h)));
        return true;
      }

      // Candidate 2: WeChat Tray Message Popup (TrayIconMessageWindow / Qt popup)
      bool looksTrayPopup =
        (w >= 140 && w <= 560 && h >= 55 && h <= 620) &&
        (
          cls.IndexOf("TrayIconMessageWindow", StringComparison.OrdinalIgnoreCase) >= 0 ||
          cls.IndexOf("QWindow", StringComparison.OrdinalIgnoreCase) >= 0 ||
          cls.IndexOf("mmui", StringComparison.OrdinalIgnoreCase) >= 0 ||
          visible
        );
      if (looksTrayPopup) {
        popupCandidates.Add(Tuple.Create(hWnd, visible, cls));
      }

      return true;
    }, IntPtr.Zero);

    // Inspect tray popup candidates (prefer visible ones first)
    popupCandidates.Sort((a, b) => b.Item2.CompareTo(a.Item2));
    foreach (var cand in popupCandidates) {
      var texts = CollectPopupTexts(cand.Item1);
      if (texts.Count == 0) continue;
      bool hasIgnoreBtn = false;
      foreach (var t in texts) {
        if (t.Contains(KwIgnoreLater) || t.Contains(KwIgnoreAll) || t.Contains(KwNewMsg)) {
          hasIgnoreBtn = true;
          break;
        }
      }
      if (hasIgnoreBtn || cand.Item3.IndexOf("TrayIconMessageWindow", StringComparison.OrdinalIgnoreCase) >= 0) {
        snap.HasTrayPopup = true;
        snap.TrayPopupVisible = cand.Item2;
        snap.TrayPopupTexts = texts;
        break;
      }
    }

    // Inspect largest / visible main window
    if (mainCandidates.Count > 0) {
      mainCandidates.Sort((a, b) => {
        int visCmp = b.Item2.CompareTo(a.Item2);
        return visCmp != 0 ? visCmp : b.Item3.CompareTo(a.Item3);
      });
      var main = mainCandidates[0];
      snap.HasMainWindow = true;
      snap.MainWindowVisible = main.Item2;
      ScanMainWindow(main.Item1, snap);
    }

    // Fallback: inspect Windows taskbar WeChat tray icon tooltip if no popup/main unread found
    if (!snap.HasTrayPopup && snap.MainUnreadItems.Count == 0) {
      snap.TrayLabel = ReadTaskbarWechatLabel();
      if (snap.TrayLabel.Length > 0 && (snap.TrayLabel.Contains(KwUnread) || snap.TrayLabel.Contains(KwNewMsg) || snap.TrayLabel.Contains("("))) {
        var m = BadgeNumRe.Match(snap.TrayLabel);
        if (m.Success) {
          int n;
          if (int.TryParse(m.Groups[1].Value, out n) && n > 0) {
            snap.TotalBadge = Math.Max(snap.TotalBadge, n);
          }
        }
      }
    }

    return snap;
  }
}
'@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies @(
  'UIAutomationClient',
  'UIAutomationTypes',
  'WindowsBase',
  'System.Core'
) -ErrorAction Stop

$parentPid = ${safeParentPid}
$lastJson = ""

while ($true) {
  if ($parentPid -gt 0) {
    try {
      $null = [System.Diagnostics.Process]::GetProcessById($parentPid)
    } catch {
      break
    }
  }

  try {
    $snap = [ToolBoxWechatUiaProbe]::ScanOnce()
    $obj = [ordered]@{
      type = "tick"
      wechatRunning = $snap.WechatRunning
      processName = $snap.ProcessName
      windowsFound = $snap.WindowsFound
      hasMainWindow = $snap.HasMainWindow
      mainWindowVisible = $snap.MainWindowVisible
      hasTrayPopup = $snap.HasTrayPopup
      trayPopupVisible = $snap.TrayPopupVisible
      trayPopupTexts = @($snap.TrayPopupTexts)
      mainUnreadItems = @($snap.MainUnreadItems)
      totalBadge = $snap.TotalBadge
      trayLabel = $snap.TrayLabel
    }
    $json = $obj | ConvertTo-Json -Compress -Depth 4
    if ($json -ne $lastJson) {
      $lastJson = $json
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    }
  } catch {
    $errObj = [ordered]@{
      type = "error"
      message = $_.Exception.Message
    } | ConvertTo-Json -Compress
    if ($errObj -ne $lastJson) {
      $lastJson = $errObj
      [Console]::Out.WriteLine($errObj)
      [Console]::Out.Flush()
    }
  }

  Start-Sleep -Milliseconds 1400
}
`
}
