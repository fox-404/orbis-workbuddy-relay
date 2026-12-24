Option Explicit
' Launch Orbis Host tray daemon with no console window.
' Also used by the 5-minute watchdog scheduled task: launcher.js has a single-instance lock,
' so repeated calls exit immediately when the daemon is already running.
Dim sh, fso, root, nodeExe, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node"
sh.CurrentDirectory = root
cmd = """" & nodeExe & """ """ & root & "\launcher.js"""
sh.Run cmd, 0, False
