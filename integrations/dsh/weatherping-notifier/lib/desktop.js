import { spawn } from 'node:child_process';

const WINDOWS_SCRIPT = `param([string]$Title, [string]$Body)
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text id="1"></text><text id="2"></text></binding></visual></toast>')
$nodes = $xml.GetElementsByTagName('text')
$nodes.Item(0).AppendChild($xml.CreateTextNode($Title)) > $null
$nodes.Item(1).AppendChild($xml.CreateTextNode($Body)) > $null
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('WeatherPing').Show($toast)`;

/** Build an argv-only command: weather text is never evaluated by a shell. */
export function desktopCommand(notification, platform = process.platform) {
  const title = String(notification.title || 'WeatherPing').slice(0, 200);
  const body = String(notification.body || '').slice(0, 1000);
  if (platform === 'darwin') {
    return {
      command: '/usr/bin/osascript',
      args: [
        '-e', 'on run argv',
        '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e', 'end run',
        '--', title, body,
      ],
    };
  }
  if (platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT, '-Title', title, '-Body', body],
    };
  }
  throw new Error(`desktop notifications are unsupported on ${platform}`);
}

export async function sendDesktopNotification(notification, options = {}) {
  const { command, args } = desktopCommand(notification, options.platform);
  await new Promise((resolve, reject) => {
    const child = (options.spawnImpl ?? spawn)(command, args, {
      stdio: 'ignore', windowsHide: true, timeout: options.timeoutMs ?? 10_000,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`desktop notification exited with code ${String(code)} signal ${String(signal)}`));
    });
  });
}
