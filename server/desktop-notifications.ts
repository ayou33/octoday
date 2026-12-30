import { childEnvironment } from './security.ts'
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'
import { createMacNotifierPreparer } from './macos-notifier.ts'

export type DesktopPayload = { title: string; body: string; url: string }
type WindowsPayload = DesktopPayload & { icon: string; image: string; origin: string }
export type DesktopCommand = (program: string, args: string[], timeout?: number) => Promise<string>
type MacAppPreparer = (command: DesktopCommand) => Promise<string | undefined>
type DesktopIcons = { windows?: string; windowsImage?: string; linux?: string }

export type NotificationMode = 'production' | 'silent' | 'record' | 'real'
export const TEST_NOTIFICATION_MARKER = '[OctoDay TEST]'

// Only an explicit per-instance environment variable selects test notification behavior.
// Unset keeps production delivery; unknown values fail fast instead of guessing.
export function resolveNotificationMode(env: NodeJS.ProcessEnv = process.env): NotificationMode {
  const raw = env.OCTODAY_TEST_NOTIFICATIONS?.trim()
  if (!raw) return 'production'
  if (raw === 'silent' || raw === 'record' || raw === 'real') return raw
  throw new Error(`OCTODAY_TEST_NOTIFICATIONS 只接受 silent、record 或 real，收到 ${JSON.stringify(raw)}`)
}

export function desktopTestMarker(mode: NotificationMode) {
  return mode === 'real' ? `${TEST_NOTIFICATION_MARKER} ` : ''
}

export function desktopPayload(notice: TaskNotification, origin: string, testMarker = ''): DesktopPayload {
  const content = [notice.title, notice.stage].filter(Boolean).join(' · ').replaceAll('\0', '').slice(0, 180).toWellFormed()
  return { title: `${testMarker}OctoDay · ${notice.label}`,
    body: testMarker ? `${testMarker}${content}` : content,
    url: new URL(taskNotificationPath(notice), origin).href }
}

export type RecordedTestNotification = {
  seq: number
  at: string
  source: 'task' | 'collaboration'
  origin: string
  notice: TaskNotification
  payload: DesktopPayload
  unexpected?: true
}

// Test-only observer for simulated desktop delivery and unexpected silent calls. When no path is
// set, entries are printed with an explicit marker so tests can never mistake them for real sends.
export function createTestNotificationLog(logPath: string | undefined) {
  let seq = 0
  return (entry: Omit<RecordedTestNotification, 'seq' | 'at'>) => {
    const record: RecordedTestNotification = { ...entry, seq: ++seq, at: new Date().toISOString() }
    const line = JSON.stringify(record)
    if (!logPath) { console.log(`OCTODAY-TEST-NOTIFICATION ${line}`); return record }
    mkdirSync(dirname(logPath), { recursive: true })
    appendFileSync(logPath, `${line}\n`)
    return record
  }
}
const exec = promisify(execFile)
const windowsIconFile = fileURLToPath(new URL('./assets/octoday.ico', import.meta.url))
const windowsImageFile = fileURLToPath(new URL('./assets/octoday.png', import.meta.url))
const linuxIconFile = fileURLToPath(new URL('./assets/octoday.png', import.meta.url))
const macNotificationScript = `on run argv
  display notification (item 2 of argv) with title (item 1 of argv)
end run`

async function desktopCommand(program: string, args: string[], timeout = 5000) {
  const { stdout } = await exec(program, args, { env: childEnvironment(), timeout, maxBuffer: 32_768, windowsHide: true })
  return stdout
}

function openDesktopUrl(url: string) {
  const child = spawn('xdg-open', [url], { env: childEnvironment(), stdio: 'ignore' })
  child.once('error', error => console.error(`无法从任务通知打开浏览器 · ${error.message}`))
  child.once('exit', code => { if (code) console.error(`无法从任务通知打开浏览器 · 退出码 ${code}`) })
  child.unref()
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const plainNotificationBody = (body: string) => body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

async function macTaskNotification({ title, body, url }: DesktopPayload, command: DesktopCommand, prepareApp: MacAppPreparer) {
  const args = ['-title', title, '-message', body, '-open', url]
  const branded = await prepareApp(command).catch(error => {
    console.error(`OctoDay macOS 通知图标准备失败，使用默认 terminal-notifier · ${(error as Error).message}`)
    return undefined
  })
  if (branded) {
    try { await command(branded, args); return }
    catch (error) {
      // A fresh branded bundle may not hold notification permission yet; keep delivery via terminal-notifier.
      console.error(`OctoDay 专用通知未送达，回退 terminal-notifier · ${(error as NodeJS.ErrnoException).code ?? '执行失败'}`)
    }
  }
  try { await command('terminal-notifier', args) }
  catch (error) {
    if (!isMissing(error)) throw error
    await command('/usr/bin/osascript', ['-e', macNotificationScript, '--', title, body])
  }
}

// Windows 10/11 promotes WinForms balloons under the host PowerShell identity.
// Register an OctoDay Start menu shortcut + AUMID and send a WinRT toast for the real app icon and name;
// older hosts without WinRT fall back to the transient notification-area balloon.
const windowsScript = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive) { exit 2 }
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OCTODAY_NOTICE_PAYLOAD)) | ConvertFrom-Json
$appId = 'OctoDay.Desktop.Notifications'
$toastShown = $false
try {
  $ico = [string]$payload.icon
  $png = [string]$payload.image
  $startMenu = [Environment]::GetFolderPath('Programs')
  $shortcut = Join-Path $startMenu 'OctoDay.lnk'
  $shortcutArgs = 'url.dll,FileProtocolHandler ' + [string]$payload.origin
  $stateDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OctoDay'
  $stampFile = Join-Path $stateDir 'notifier-shortcut.txt'
  $stamp = @($appId, $ico, $shortcut, $shortcutArgs) -join [Environment]::NewLine
  $current = if (Test-Path -LiteralPath $stampFile) { [IO.File]::ReadAllText($stampFile) } else { '' }
  if (!(Test-Path -LiteralPath $shortcut) -or $current -ne $stamp) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class OctoDayToast {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  private class ShellLink { }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
  private interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
    void GetIDList(out IntPtr ppidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
    void GetHotkey(out short pwHotkey);
    void SetHotkey(short wHotkey);
    void GetShowCmd(out int piShowCmd);
    void SetShowCmd(int iShowCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
    void Resolve(IntPtr hwnd, uint fFlags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
  }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  private interface IPropertyStore {
    void GetCount(out uint cProps);
    void GetAt(uint iProp, out PROPERTYKEY pkey);
    void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    void Commit();
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Sequential)]
  private struct PROPVARIANT {
    public ushort vt;
    public ushort r1;
    public ushort r2;
    public ushort r3;
    public IntPtr ptr;
    public IntPtr ptr2;
  }

  [DllImport("ole32.dll")]
  private static extern int PropVariantClear(ref PROPVARIANT pvar);

  public static void Create(string shortcut, string target, string args, string iconPath, string appId) {
    IShellLinkW link = (IShellLinkW)new ShellLink();
    link.SetPath(target);
    link.SetArguments(args);
    link.SetIconLocation(iconPath, 0);
    link.SetDescription("OctoDay");
    IPropertyStore store = (IPropertyStore)link;
    PROPERTYKEY key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    PROPVARIANT value = new PROPVARIANT { vt = 31, ptr = Marshal.StringToCoTaskMemUni(appId) };
    try {
      store.SetValue(ref key, ref value);
      store.Commit();
    } finally {
      PropVariantClear(ref value);
    }
    ((IPersistFile)link).Save(shortcut, true);
  }
}
"@
    [OctoDayToast]::Create($shortcut, (Join-Path $env:SystemRoot 'System32\rundll32.exe'), $shortcutArgs, $ico, $appId)
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [IO.File]::WriteAllText($stampFile, $stamp)
  }
  try {
    $identity = "HKCU:\Software\Classes\AppUserModelId\$appId"
    New-Item -Path $identity -Force | Out-Null
    Set-ItemProperty -Path $identity -Name DisplayName -Value 'OctoDay'
    Set-ItemProperty -Path $identity -Name IconUri -Value $ico
  } catch {}
  $title = [System.Security.SecurityElement]::Escape([string]$payload.title)
  $body = [System.Security.SecurityElement]::Escape([string]$payload.body)
  $url = [System.Security.SecurityElement]::Escape([string]$payload.url)
  $image = [System.Security.SecurityElement]::Escape(([System.Uri]$png).AbsoluteUri)
  $xmlText = @"
<toast activationType="protocol" launch="$url">
  <visual>
    <binding template="ToastGeneric">
      <text>$title</text>
      <text>$body</text>
      <image placement="appLogoOverride" hint-crop="circle" src="$image"/>
    </binding>
  </visual>
</toast>
"@
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($xmlText)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
  $toastShown = $true
} catch {}
if (-not $toastShown) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $icon = New-Object System.Windows.Forms.NotifyIcon
  $timer = New-Object System.Windows.Forms.Timer
  $customIcon = $null
  try {
    $icon.Icon = [System.Drawing.SystemIcons]::Information
    try {
      $customIcon = New-Object System.Drawing.Icon -ArgumentList ([string]$payload.icon)
      $icon.Icon = $customIcon
    } catch {}
    $icon.Text = 'OctoDay'
    $icon.add_BalloonTipClicked({ Start-Process -FilePath $payload.url; [System.Windows.Forms.Application]::ExitThread() })
    $icon.add_BalloonTipClosed({ [System.Windows.Forms.Application]::ExitThread() })
    $timer.Interval = 12000
    $timer.add_Tick({ [System.Windows.Forms.Application]::ExitThread() })
    $icon.Visible = $true
    $timer.Start()
    $icon.ShowBalloonTip(8000, $payload.title, $payload.body, [System.Windows.Forms.ToolTipIcon]::Info)
    [System.Windows.Forms.Application]::Run()
  } finally {
    $timer.Dispose()
    $icon.Dispose()
    if ($null -ne $customIcon) { $customIcon.Dispose() }
  }
}
`, 'utf16le').toString('base64')

function windowsTaskNotification(notice: WindowsPayload) {
  const payload = Buffer.from(JSON.stringify(notice)).toString('base64')
  const root = process.env.SystemRoot
  const program = root ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'
  const child = spawn(program, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', windowsScript], {
    env: { ...childEnvironment(), OCTODAY_NOTICE_PAYLOAD: payload }, windowsHide: true, stdio: 'ignore', timeout: 15_000,
  })
  child.once('error', error => console.error(`Windows 任务通知无法启动 · ${error.message}`))
  child.once('exit', code => { if (code) console.error(`Windows 任务通知未送达 · 退出码 ${code}`) })
  return new Promise<void>(resolve => { child.once('close', () => resolve()); child.unref() })
}

export function createDesktopNotifier(platform = process.platform, command: DesktopCommand = desktopCommand, openUrl = openDesktopUrl, prepareMacApp?: MacAppPreparer, icons: DesktopIcons = {}, options: { testMarker?: string } = {}) {
  let linuxHelp: Promise<string> | undefined
  const defaultPrepare: MacAppPreparer = prepareMacApp ?? (() => createMacNotifierPreparer({ command }))()
  const windowsIcon = icons.windows ?? windowsIconFile
  const windowsImage = icons.windowsImage ?? windowsImageFile
  const linuxIcon = icons.linux ?? linuxIconFile
  return async (notice: TaskNotification, origin: string) => {
    const payload = desktopPayload(notice, origin, options.testMarker)
    try {
      if (platform === 'win32') return await windowsTaskNotification({ ...payload, icon: windowsIcon, image: windowsImage, origin: new URL('/', origin).href })
      if (platform === 'darwin') return await macTaskNotification(payload, command, defaultPrepare)
      if (platform !== 'linux') return

      linuxHelp ??= command('notify-send', ['--help']).catch(error => { linuxHelp = undefined; throw error })
      const help = await linuxHelp
      const actions = /--action\b/.test(help)
      const args = ['--expire-time=10000']
      if (/--app-name\b/.test(help)) args.push('--app-name=OctoDay')
      if (/--icon\b/.test(help)) args.push(`--icon=${linuxIcon}`)
      if (actions) args.push('--action=octoday-open=打开任务')
      args.push('--', payload.title, plainNotificationBody(payload.body))
      const picked = await command('notify-send', args, 12_000).catch(error => {
        // A desktop may keep a notification after notify-send stops waiting for its action.
        if (actions && error?.killed && error?.signal === 'SIGTERM') return ''
        throw error
      })
      if (actions && picked.trim() === 'octoday-open') openUrl(payload.url)
    } catch (error) {
      if (platform === 'linux' && isMissing(error)) throw new Error('Linux 系统通知需要可用的 notify-send')
      const result = error as NodeJS.ErrnoException & { signal?: string }
      throw new Error(`${platform} 桌面通知命令执行失败（${result.code ?? result.signal ?? '未知错误'}）`)
    }
  }
}
