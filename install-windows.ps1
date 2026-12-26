# Installs Stremio + Downloads for the current user. No administrator rights needed.
# Remove again with: install-windows.cmd -Uninstall   (your downloaded videos are kept)
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$app = Join-Path $env:LOCALAPPDATA 'StremioDownloads'
$node = Join-Path $app 'node.exe'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Stremio Downloads service.lnk'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Stremio + Downloads.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Stremio + Downloads.lnk'

function Stop-OurService {
    # Only our own copy of node, never another program's.
    Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | Stop-Process -Force
    Start-Sleep -Milliseconds 500
}

if ($Uninstall) {
    Stop-OurService
    Remove-Item $app -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $startup, $menu, $desktop -Force -ErrorAction SilentlyContinue
    Write-Host 'Removed. Your videos are still in Videos\Stremio.'
    exit 0
}

$stremio = @(
    "$env:LOCALAPPDATA\Programs\Stremio\stremio-shell-ng.exe",
    "$env:ProgramFiles\Stremio\stremio-shell-ng.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $stremio) {
    Write-Host 'Stremio 5 was not found. Install it from https://www.stremio.com/downloads and run this again.' -ForegroundColor Red
    exit 1
}

Stop-OurService
New-Item $app -ItemType Directory -Force | Out-Null
Remove-Item (Join-Path $app 'web') -Recurse -Force -ErrorAction SilentlyContinue
foreach ($name in 'node.exe', 'server.mjs', 'update.mjs', 'version.txt', 'icon.ico', 'web') { Copy-Item (Join-Path $PSScriptRoot $name) $app -Recurse -Force }

# wscript starts the service without leaving a console window open.
$vbs = Join-Path $app 'start.vbs'
Set-Content $vbs -Encoding Unicode -Value @"
Set shell = CreateObject("WScript.Shell")
shell.Run """$node"" ""$(Join-Path $app 'server.mjs')""", 0, False
"@

# Only one Stremio can run at a time, and a running one ignores --webui-url: close a regular one first.
$launch = Join-Path $app 'launch.vbs'
Set-Content $launch -Encoding Unicode -Value @"
closed = False
For Each p In GetObject("winmgmts:").ExecQuery("SELECT * FROM Win32_Process WHERE Name = 'stremio-shell-ng.exe'")
    If InStr(p.CommandLine & "", "127.0.0.1:11471") = 0 Then
        p.Terminate
        closed = True
    End If
Next
If closed Then WScript.Sleep 2000
CreateObject("WScript.Shell").Run """$stremio"" --webui-url=http://127.0.0.1:11471/", 1, False
"@

$shell = New-Object -ComObject WScript.Shell
function New-Shortcut($path, $target, $arguments, $icon) {
    $link = $shell.CreateShortcut($path)
    $link.TargetPath = $target
    $link.Arguments = $arguments
    $link.IconLocation = $icon
    $link.Save()
}
New-Shortcut $startup "$env:SystemRoot\System32\wscript.exe" "`"$vbs`"" $stremio
foreach ($path in $menu, $desktop) { New-Shortcut $path "$env:SystemRoot\System32\wscript.exe" "`"$launch`"" (Join-Path $app 'icon.ico') }

Start-Process "$env:SystemRoot\System32\wscript.exe" "`"$vbs`""
Start-Sleep -Seconds 3
try {
    Invoke-WebRequest 'http://127.0.0.1:11471/' -UseBasicParsing | Out-Null
} catch {
    Write-Host 'The downloads service did not start.' -ForegroundColor Red
    exit 1
}
Write-Host "Done. Open 'Stremio + Downloads' (it closes a regular Stremio if one is open)." -ForegroundColor Green
