Option Explicit
' Install desktop, Start Menu, and Startup shortcuts for the Orbis Host tray daemon.
' Run: cscript //nologo tray\install-shortcuts.vbs
Dim sh, fso, tray, vbs, ico, targets(2), i, lnk, s
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
tray = fso.GetParentFolderName(WScript.ScriptFullName)
vbs = tray & "\start-hidden.vbs"
ico = tray & "\orbis.ico"
targets(0) = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\Desktop\Orbis Host.lnk"
targets(1) = sh.ExpandEnvironmentStrings("%APPDATA%") & "\Microsoft\Windows\Start Menu\Programs\Orbis Host.lnk"
targets(2) = sh.ExpandEnvironmentStrings("%APPDATA%") & "\Microsoft\Windows\Start Menu\Programs\Startup\Orbis Host.lnk"
For i = 0 To 2
  Set s = sh.CreateShortcut(targets(i))
  s.TargetPath = "C:\Windows\System32\wscript.exe"
  s.Arguments = """" & vbs & """"
  s.WorkingDirectory = tray
  s.IconLocation = ico & ", 0"
  s.Description = "Orbis Host - WorkBuddy Relay tray daemon"
  s.Save
  WScript.Echo "LNK " & targets(i) & " = " & fso.FileExists(targets(i))
Next
