# VeresiyePro — Windows 10/11 (64-bit) Release Build & Packaging Script
# Produces NSIS (.exe) and MSI (.msi) installers with SHA-256 verification.

$ErrorActionPreference = "Stop"

Write-Host "`n[1/4] Canli SQLite 3 + Cokme Kurtarma Testleri..." -ForegroundColor Cyan
python3 tests/verify_core_sqlite.py

Write-Host "`n[2/4] Rust Cekirdek Birim Testleri (cargo test)..." -ForegroundColor Cyan
Push-Location src-tauri
cargo test
Pop-Location

Write-Host "`n[3/4] Frontend TypeScript + Vite Release Derlemesi..." -ForegroundColor Cyan
npm ci
npm run build

Write-Host "`n[4/4] Windows NSIS (.exe) & MSI (.msi) Kurulum Paketi Uretimi..." -ForegroundColor Cyan
npm run tauri build -- --bundles nsis,msi

$nsisDir = "src-tauri\target\release\bundle\nsis"
$msiDir  = "src-tauri\target\release\bundle\msi"

Write-Host "`n=== URETILEN KURULUM DOSYALARI & SHA-256 ===" -ForegroundColor Green
Get-ChildItem -Path $nsisDir, $msiDir -Include *.exe, *.msi -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
    Write-Host ("  {0} ({1:N2} MB)" -f $_.FullName, ($_.Length / 1MB))
    Write-Host ("    SHA-256: {0}" -f $hash)
}
