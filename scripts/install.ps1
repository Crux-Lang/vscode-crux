# scripts/install.ps1: Download, verify SHA-256, and install the Crux VS Code extension
# Works on Windows PowerShell 5.1+ and PowerShell 7+.

$ErrorActionPreference = "Stop"
$OldProgress = $ProgressPreference
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13

$Version = if ($env:CRUX_VSCODE_VERSION) { $env:CRUX_VSCODE_VERSION } else { "0.1.0" }
$BaseUrl = if ($env:CRUX_VSCODE_REPO)    { $env:CRUX_VSCODE_REPO }
           elseif ($Version -eq "latest") { "https://github.com/Crux-Lang/vscode-crux/releases/latest/download" }
           else { "https://github.com/Crux-Lang/vscode-crux/releases/download/v$Version" }
$Vsix    = "crux-lang-$Version.vsix"

$TmpDir = Join-Path ([IO.Path]::GetTempPath()) ("crux-vscode-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

function Find-CodeCli {
    if ($env:VSCODE_CLI -and (Get-Command $env:VSCODE_CLI -ErrorAction SilentlyContinue)) {
        return $env:VSCODE_CLI
    }
    foreach ($Name in @("code", "code-insiders", "codium", "cursor")) {
        $Cmd = Get-Command $Name -ErrorAction SilentlyContinue
        if ($Cmd) { return $Cmd.Source }
    }
    $Fallbacks = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\bin\code.cmd"),
        (Join-Path $env:ProgramFiles "Microsoft VS Code\bin\code.cmd"),
        (Join-Path ${env:ProgramFiles(x86)} "Microsoft VS Code\bin\code.cmd")
    )
    foreach ($PathCand in $Fallbacks) {
        if ($PathCand -and (Test-Path $PathCand)) { return $PathCand }
    }
    return $null
}

try {
    $SumsPath = Join-Path $TmpDir "SHA256SUMS.txt"
    $VsixPath = Join-Path $TmpDir $Vsix

    Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing
    $Expected = $null
    foreach ($Line in Get-Content $SumsPath) {
        $Parts = $Line.Trim() -split '\s+'
        if ($Parts.Length -lt 2) { continue }
        $Name = $Parts[1].TrimStart('*')
        if (($Version -eq "latest" -and $Name -like "crux-lang-*.vsix") -or $Name -eq $Vsix) {
            $Vsix = $Name
            $VsixPath = Join-Path $TmpDir $Vsix
            $Expected = $Parts[0].ToLowerInvariant()
            break
        }
    }
    if (-not $Expected) {
        throw "SHA256SUMS.txt does not list $Vsix (fail-closed)"
    }

    Invoke-WebRequest -Uri "$BaseUrl/$Vsix" -OutFile $VsixPath -UseBasicParsing
    $Actual = (Get-FileHash -Path $VsixPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) {
        throw "SHA-256 mismatch for $Vsix (expected $Expected, actual $Actual)"
    }
    Write-Host "[PASS] Verified SHA-256 for $Vsix"

    $CodeCli = Find-CodeCli
    if (-not $CodeCli) {
        throw "VS Code CLI ('code') not found. Open VS Code -> Ctrl+Shift+P -> 'Shell Command: Install code command in PATH', or install $Vsix manually."
    }

    & $CodeCli --install-extension $VsixPath --force
    if ($LASTEXITCODE -ne 0) {
        throw "VS Code extension installation failed with exit code $LASTEXITCODE"
    }
    Write-Host "[PASS] Installed Crux Language Support ($Version) into VS Code"
} finally {
    $ProgressPreference = $OldProgress
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
