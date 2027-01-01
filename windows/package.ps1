# Builds the Windows app and puts it, with the model, into build\BetterPrivacy-windows-x64\ and a .zip of it.
#   powershell -File windows\package.ps1
# Needs Rust with the MSVC tools. The result is not signed.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

if (-not (Test-Path "model\onnxruntime.dll")) {
    cargo run --release -p schild-assets
    if ($LASTEXITCODE -ne 0) { throw "fetching the model files failed" }
}
cargo build --release -p schild-windows
if ($LASTEXITCODE -ne 0) { throw "the build failed" }

$out = "build\BetterPrivacy-windows-x64"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item "target\release\BetterPrivacy.exe" $out
# the model, ONNX Runtime and their licences sit next to the program
Copy-Item -Recurse "model" (Join-Path $out "model")
Copy-Item "LICENSE" (Join-Path $out "LICENSE.txt")
Copy-Item "NOTICE" (Join-Path $out "NOTICE.txt")

$zip = "$out.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $out -DestinationPath $zip
Write-Host "built $out and $zip"
