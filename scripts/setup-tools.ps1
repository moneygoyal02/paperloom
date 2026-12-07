<#
.SYNOPSIS
    Fetches portable copies of the optional external converters into ./tools (Windows).

.DESCRIPTION
    Paperloom works without these, but some tools use them when present:

      ghostscript  -> a last resort of Repair PDF, for files nothing else can read
      libreoffice  -> high-fidelity Word / Excel / PowerPoint to PDF
      tessdata     -> OCR for scanned PDFs (PDF to TXT)

    Nothing is installed system-wide: no administrator rights, no registry
    changes, no PATH changes. Everything lands in the project's ./tools folder,
    which the app auto-detects. Delete the folder to undo.

    On Linux/macOS (or in Docker) install the packages with your package
    manager instead - see docs/04-deployment.md.

.EXAMPLE
    pwsh scripts/setup-tools.ps1
    pwsh scripts/setup-tools.ps1 -Tools ghostscript,tessdata
#>
param(
    [string[]]$Tools = @("ghostscript", "libreoffice", "tessdata"),
    [string]$OcrLanguages = "eng"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# Accept "a,b,c" passed as one string as well as a real array.
$Tools = $Tools | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }

$projectRoot = Split-Path -Parent $PSScriptRoot
$toolsRoot = Join-Path $projectRoot "tools"
$downloadRoot = Join-Path $toolsRoot "_downloads"
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null

function Find-SevenZip {
    $candidates = @(
        (Get-Command 7z -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1),
        "C:\Program Files\7-Zip\7z.exe",
        "C:\Program Files (x86)\7-Zip\7z.exe",
        "C:\ProgramData\chocolatey\tools\7z.exe"
    ) | Where-Object { $_ -and (Test-Path $_) }
    return $candidates | Select-Object -First 1
}

function Save-File([string]$Url, [string]$Destination) {
    if (Test-Path $Destination) {
        Write-Host "  already downloaded: $Destination"
        return
    }
    Write-Host "  downloading $Url"
    $temporary = "$Destination.part"
    & curl.exe --fail --location --silent --show-error --retry 3 --output $temporary $Url
    if ($LASTEXITCODE -ne 0) {
        throw "Download failed: $Url"
    }
    Move-Item -Force $temporary $Destination
}

function Install-Ghostscript {
    $target = Join-Path $toolsRoot "ghostscript"
    if (Get-ChildItem -Path $target -Recurse -Filter "gswin64c.exe" -ErrorAction SilentlyContinue) {
        Write-Host "Ghostscript already present in $target"
        return
    }
    $sevenZip = Find-SevenZip
    if (-not $sevenZip) {
        throw "7-Zip is required to unpack Ghostscript without installing it. Install 7-Zip or install Ghostscript normally and set GHOSTSCRIPT_PATH."
    }
    Write-Host "Ghostscript: locating latest release"
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/ArtifexSoftware/ghostpdl-downloads/releases/latest" -Headers @{ "User-Agent" = "paperloom-setup" }
    $asset = $release.assets | Where-Object { $_.name -match "^gs\d+w64\.exe$" } | Select-Object -First 1
    if (-not $asset) {
        throw "Could not find a 64-bit Windows Ghostscript build in release $($release.tag_name)."
    }
    $installer = Join-Path $downloadRoot $asset.name
    Save-File $asset.browser_download_url $installer
    Write-Host "  unpacking to $target"
    & $sevenZip x $installer "-o$target" -y | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "7-Zip could not unpack $installer"
    }
    $binary = Get-ChildItem -Path $target -Recurse -Filter "gswin64c.exe" | Select-Object -First 1
    if (-not $binary) {
        throw "gswin64c.exe was not found after unpacking."
    }
    Write-Host "Ghostscript ready: $($binary.FullName)"
}

function Install-LibreOffice {
    $target = Join-Path $toolsRoot "libreoffice"
    if (Get-ChildItem -Path $target -Recurse -Filter "soffice.exe" -ErrorAction SilentlyContinue) {
        Write-Host "LibreOffice already present in $target"
        return
    }
    Write-Host "LibreOffice: locating latest stable release"
    $listing = (Invoke-WebRequest -UseBasicParsing -Uri "https://download.documentfoundation.org/libreoffice/stable/").Content
    $versions = [regex]::Matches($listing, 'href="(\d+\.\d+\.\d+)/"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object { [version]$_ } -Unique
    if (-not $versions) {
        throw "Could not read the LibreOffice release listing."
    }
    $version = $versions | Select-Object -Last 1
    $fileName = "LibreOffice_${version}_Win_x86-64.msi"
    $installer = Join-Path $downloadRoot $fileName
    Save-File "https://download.documentfoundation.org/libreoffice/stable/$version/win/x86_64/$fileName" $installer
    Write-Host "  unpacking to $target (administrative image, nothing is installed)"
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    $process = Start-Process -FilePath "msiexec.exe" -ArgumentList @("/a", "`"$installer`"", "/qn", "TARGETDIR=`"$target`"") -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw "msiexec exited with code $($process.ExitCode)."
    }
    $binary = Get-ChildItem -Path $target -Recurse -Filter "soffice.exe" | Select-Object -First 1
    if (-not $binary) {
        throw "soffice.exe was not found after unpacking."
    }
    Write-Host "LibreOffice ready: $($binary.FullName)"
}

function Install-Tessdata {
    $target = Join-Path $toolsRoot "tessdata"
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    foreach ($language in ($OcrLanguages -split "[,+]" | Where-Object { $_ })) {
        $destination = Join-Path $target "$language.traineddata"
        Save-File "https://github.com/tesseract-ocr/tessdata_fast/raw/main/$language.traineddata" $destination
    }
    Write-Host "Tesseract language data ready: $target"
}

$failures = @()
foreach ($tool in $Tools) {
    try {
        switch ($tool) {
            "ghostscript" { Install-Ghostscript }
            "libreoffice" { Install-LibreOffice }
            "tessdata" { Install-Tessdata }
            default { Write-Warning "Unknown tool '$tool' (expected ghostscript, libreoffice, tessdata)." }
        }
    } catch {
        $failures += $tool
        Write-Warning "${tool}: $($_.Exception.Message)"
    }
}

if ($failures.Count -gt 0) {
    Write-Host "Finished with problems: $($failures -join ', ')"
    exit 1
}
Write-Host "All requested tools are ready in $toolsRoot"
