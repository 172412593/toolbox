param(
  [string]$AppId = 'ToolBox.SmartTodo',
  [string]$DisplayName = 'ToolBox 待办提醒',
  [string]$IconPath = ''
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

# Register per-user AppUserModelId (zero admin rights required) so Windows 10/11
# displays native Action Center toasts with branded title & icon.
function Ensure-Aumid {
  param([string]$Id, [string]$Name, [string]$Icon)
  try {
    $regPath = "HKCU:\Software\Classes\AppUserModelId\$Id"
    if (-not (Test-Path $regPath)) {
      New-Item -Path $regPath -Force | Out-Null
    }
    Set-ItemProperty -Path $regPath -Name 'DisplayName' -Value $Name -Type String -Force
    Set-ItemProperty -Path $regPath -Name 'IconBackgroundColor' -Value 'FF18181B' -Type String -Force
    if ($Icon -and (Test-Path -LiteralPath $Icon)) {
      Set-ItemProperty -Path $regPath -Name 'IconUri' -Value $Icon -Type String -Force
    }
  } catch {
    # Non-fatal; fallback still attempts delivery
  }
}

Ensure-Aumid -Id $AppId -Name $DisplayName -Icon $IconPath

# Load WinRT Toast types
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
[void][Windows.UI.Notifications.ToastActivatedEventArgs, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.UI.Notifications.ToastDismissedEventArgs, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.UI.Notifications.ToastFailedEventArgs, Windows.UI.Notifications, ContentType = WindowsRuntime]

Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Reflection;
using System.Text;

public sealed class TbToastBridge {
  private static readonly object WriteLock = new object();
  public static readonly ConcurrentDictionary<string, object> ActiveToasts = new ConcurrentDictionary<string, object>();

  private readonly string _tag;
  private readonly string _todoId;

  public TbToastBridge(string tag, string todoId) {
    _tag = tag ?? "";
    _todoId = todoId ?? "";
  }

  private static string JsonEscape(string s) {
    if (s == null) return "";
    var sb = new StringBuilder(s.Length + 8);
    foreach (char c in s) {
      switch (c) {
        case '\\': sb.Append("\\\\"); break;
        case '"': sb.Append("\\\""); break;
        case '\r': sb.Append("\\r"); break;
        case '\n': sb.Append("\\n"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c);
          else sb.Append(c);
          break;
      }
    }
    return sb.ToString();
  }

  public static void EmitJson(string eventName, string tag, string todoId, string detail) {
    string line = "{\"event\":\"" + JsonEscape(eventName) +
      "\",\"tag\":\"" + JsonEscape(tag) +
      "\",\"todoId\":\"" + JsonEscape(todoId) +
      "\",\"detail\":\"" + JsonEscape(detail) + "\"}";
    lock (WriteLock) {
      Console.Out.WriteLine(line);
      Console.Out.Flush();
    }
  }

  private static string ReadPropString(object obj, string propName) {
    if (obj == null) return "";
    try {
      var t = obj.GetType();
      var p = t.GetProperty(propName);
      if (p != null) {
        var val = p.GetValue(obj, null);
        if (val != null) return val.ToString();
      }
      foreach (var iface in t.GetInterfaces()) {
        var ip = iface.GetProperty(propName);
        if (ip != null) {
          var val = ip.GetValue(obj, null);
          if (val != null) return val.ToString();
        }
      }
    } catch {}
    return "";
  }

  public void OnActivated(object sender, object args) {
    object ignored;
    ActiveToasts.TryRemove(_tag, out ignored);
    string argStr = ReadPropString(args, "Arguments");
    EmitJson("activated", _tag, _todoId, argStr);
  }

  public void OnDismissed(object sender, object args) {
    object ignored;
    ActiveToasts.TryRemove(_tag, out ignored);
    string reason = ReadPropString(args, "Reason");
    EmitJson("dismissed", _tag, _todoId, reason);
  }

  public void OnFailed(object sender, object args) {
    object ignored;
    ActiveToasts.TryRemove(_tag, out ignored);
    string err = ReadPropString(args, "ErrorCode");
    EmitJson("failed", _tag, _todoId, err);
  }

  public static void WireAndTrack(object toast, string tag, string todoId) {
    var rec = new TbToastBridge(tag, todoId);
    var t = toast.GetType();
    WireEvent(t, toast, "Activated", rec, "OnActivated");
    WireEvent(t, toast, "Dismissed", rec, "OnDismissed");
    WireEvent(t, toast, "Failed", rec, "OnFailed");
    ActiveToasts[tag] = toast;
  }

  private static void WireEvent(Type t, object target, string eventName, object receiver, string methodName) {
    var addMethod = t.GetMethod("add_" + eventName);
    if (addMethod == null) return;
    var paramType = addMethod.GetParameters()[0].ParameterType;
    var method = receiver.GetType().GetMethod(methodName);
    var del = Delegate.CreateDelegate(paramType, receiver, method);
    addMethod.Invoke(target, new object[] { del });
  }
}
"@

function Escape-Xml([string]$s) {
  if ($null -eq $s) { return '' }
  return [System.Security.SecurityElement]::Escape($s)
}

$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId)
[TbToastBridge]::EmitJson('ready', '', '', $AppId)

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  try {
    $cmd = ConvertFrom-Json $trimmed
    if ($cmd.cmd -eq 'ping') {
      [TbToastBridge]::EmitJson('pong', '', '', '')
      continue
    }
    if ($cmd.cmd -eq 'quit') {
      break
    }
    if ($cmd.cmd -eq 'remove') {
      $rmTag = [string]$cmd.tag
      if ($rmTag) {
        try {
          [Windows.UI.Notifications.ToastNotificationManager]::History.Remove($rmTag, 'smart_todo', $AppId)
        } catch {}
        $outRef = $null
        [void][TbToastBridge]::ActiveToasts.TryRemove($rmTag, [ref]$outRef)
      }
      continue
    }
    if ($cmd.cmd -eq 'show') {
      $tag = [string]$cmd.tag
      if (-not $tag) { $tag = 't' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString().Substring(5) }
      if ($tag.Length -gt 16) { $tag = $tag.Substring(0, 16) }
      $todoId = [string]$cmd.todoId
      $title = Escape-Xml ([string]$cmd.title)
      $body = Escape-Xml ([string]$cmd.body)
      $sub = Escape-Xml ([string]$cmd.sub)

      $argOpen = Escape-Xml ("action=open&id=$todoId")
      $argDone = Escape-Xml ("action=complete&id=$todoId")
      $argSnooze10 = Escape-Xml ("action=snooze&minutes=10&id=$todoId")
      $argSnooze60 = Escape-Xml ("action=snooze&minutes=60&id=$todoId")

      $subNode = if ($sub) { "<text placement=`"attribution`">$sub</text>" } else { '' }
      $bodyNode = if ($body) { "<text>$body</text>" } else { '' }

      $toastXmlStr = @"
<toast duration="long" scenario="reminder" launch="$argOpen">
  <visual>
    <binding template="ToastGeneric">
      <text hint-maxLines="2">$title</text>
      $bodyNode
      $subNode
    </binding>
  </visual>
  <actions>
    <action content="✓ 已完成" arguments="$argDone" activationType="foreground" />
    <action content="10分钟后" arguments="$argSnooze10" activationType="foreground" />
    <action content="1小时后" arguments="$argSnooze60" activationType="foreground" />
  </actions>
  <audio src="ms-winsoundevent:Notification.Reminder" />
</toast>
"@

      $xmlDoc = New-Object Windows.Data.Xml.Dom.XmlDocument
      $xmlDoc.LoadXml($toastXmlStr)
      $toast = [Windows.UI.Notifications.ToastNotification]::new($xmlDoc)
      $toast.Tag = $tag
      $toast.Group = 'smart_todo'
      [TbToastBridge]::WireAndTrack($toast, $tag, $todoId)
      $notifier.Show($toast)
      [TbToastBridge]::EmitJson('shown', $tag, $todoId, $title)
    }
  } catch {
    [TbToastBridge]::EmitJson('error', '', '', $_.Exception.Message)
  }
}
