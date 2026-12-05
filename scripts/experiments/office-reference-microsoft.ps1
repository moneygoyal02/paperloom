# The second reference of the Office conversions: every document of the set, printed to a PDF by
# the Microsoft Office program it was written for (docs/17-phase-4-plan.md, section 5.2).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/experiments/office-reference-microsoft.ps1 `
#       -Documents <folder of the documents> -Target <folder for the PDFs> [-Only word,excel,powerpoint] [-Seconds 60]
#
# A development tool for a computer that has Microsoft Office: Office is not part of the product
# and nothing here is needed to build or to run it. For every document Word, Excel or PowerPoint
# is started without a window, opens a copy of the document read-only, prints it the way "Save
# as PDF" does, and is closed again. One start for one document, each in a process of its own
# with a limit of time, because an Office program that has been open for a few seconds may stop
# answering (one that is not activated does), and a call to it then never returns.
#
# A program that is already running is left alone: its documents are skipped and the script
# says so, because closing it could cost somebody their unsaved work. What is ended, when it
# does not leave by itself, is only a program that was started for automation after this script
# began and that shows no window. No setting of Office is changed.
#
# Excel prints a sheet on the paper of the computer's printer when the sheet's own paper is A4
# and the printer holds Letter, or the other way round, and makes everything smaller to fit
# ("Scale content for A4 or 8.5 x 11 paper sizes"). Its PDF of such a sheet says how Excel
# prints on that computer, not how the sheet is laid out: compare workbooks whose paper is the
# printer's.
param(
    [Parameter(Mandatory = $true)][string]$Documents,
    [Parameter(Mandatory = $true)][string]$Target,
    [string]$Only = "word,excel,powerpoint",
    [int]$Seconds = 60
)

$ErrorActionPreference = "Stop"
$Documents = (Resolve-Path $Documents).Path
New-Item -ItemType Directory -Force -Path $Target | Out-Null
$Target = (Resolve-Path $Target).Path
# Everything is printed into a folder made for this run and moved to the target afterwards.
$work = Join-Path ([System.IO.Path]::GetTempPath()) ("paperloom-office-reference-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $work | Out-Null
$report = [ordered]@{ programs = [ordered]@{}; documents = @() }
$families = $Only.Split(",") | ForEach-Object { $_.Trim().ToLower() }
# A template (.dotx, .xltx, .potx) is a document of its kind and is printed as one: the
# templates Office itself ships are documents that Office wrote, which the set has few of.
$kinds = @(
    @{ family = "word"; extensions = @(".docx", ".dotx"); process = "WINWORD" },
    @{ family = "excel"; extensions = @(".xlsx", ".xltx"); process = "EXCEL" },
    @{ family = "powerpoint"; extensions = @(".pptx", ".ppsx", ".potx"); process = "POWERPNT" }
)

# The programs of one name that were started for automation and show no window.
function Get-Automated([string]$name) {
    @(Get-CimInstance Win32_Process -Filter "Name='$name.EXE'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "(?i)(-Embedding|/automation)" } |
        ForEach-Object { [int]$_.ProcessId } |
        Where-Object { $running = Get-Process -Id $_ -ErrorAction SilentlyContinue; $running -and [string]::IsNullOrEmpty($running.MainWindowTitle) })
}

# A program that was asked to leave is given a moment, then ended; the next document waits
# until it is gone.
function Stop-Automated([string]$name) {
    $deadline = (Get-Date).AddSeconds(6)
    while ((Get-Date) -lt $deadline -and (Get-Automated $name).Count -gt 0) {
        Start-Sleep -Milliseconds 300
    }
    foreach ($id in (Get-Automated $name)) {
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $id -Timeout 10 -ErrorAction SilentlyContinue
    }
}

# What one process does for one document; its last line of output names the program.
$print = {
    param([string]$family, [string]$source, [string]$pdf)
    $ErrorActionPreference = "Stop"
    if ($family -eq "word") {
        $program = New-Object -ComObject Word.Application
        # Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles)
        $document = $program.Documents.Open($source, $false, $true, $false)
        # 17 is wdExportFormatPDF.
        $document.ExportAsFixedFormat($pdf, 17)
        $document.Close(0)
    } elseif ($family -eq "excel") {
        $program = New-Object -ComObject Excel.Application
        # Open(Filename, UpdateLinks, ReadOnly)
        $workbook = $program.Workbooks.Open($source, 0, $true)
        # 0 is xlTypePDF; the whole workbook, with its print areas.
        $workbook.ExportAsFixedFormat(0, $pdf)
        $workbook.Close($false)
    } else {
        $program = New-Object -ComObject PowerPoint.Application
        # Open(FileName, ReadOnly, Untitled, WithWindow): -1 is true, 0 is false.
        $presentation = $program.Presentations.Open($source, -1, 0, 0)
        # A hidden slide is not printed: what the dialog "Save as PDF" does unless asked otherwise.
        $presentation.PrintOptions.PrintHiddenSlides = 0
        # 32 is ppSaveAsPDF.
        $presentation.SaveAs($pdf, 32)
        $presentation.Close()
    }
    $name = "$($program.Name) $($program.Version) (build $($program.Build))"
    try { $program.Quit() } catch { }
    $name
}

try {
    $number = 0
    foreach ($kind in $kinds) {
        if ($families -notcontains $kind.family) { continue }
        $files = @(Get-ChildItem -Path $Documents -File | Where-Object { $kind.extensions -contains $_.Extension.ToLower() } | Sort-Object Name)
        $open = $false
        foreach ($file in $files) {
            # A program that is just leaving is still listed for a moment; one that stays is somebody's.
            $deadline = (Get-Date).AddSeconds(8)
            while (-not $open -and (Get-Date) -lt $deadline -and @(Get-Process -Name $kind.process -ErrorAction SilentlyContinue).Count -gt 0) {
                Start-Sleep -Milliseconds 250
            }
            $open = $open -or @(Get-Process -Name $kind.process -ErrorAction SilentlyContinue).Count -gt 0
            if ($open) {
                Write-Output "SKIPPED $($file.Name): $($kind.process) is already running, and this script does not touch a program somebody has open"
                $report.documents += [ordered]@{ file = $file.Name; written = $false; error = "$($kind.process) was open" }
                continue
            }
            $number += 1
            $folder = Join-Path $work "$number"
            New-Item -ItemType Directory -Force -Path $folder | Out-Null
            $copy = Join-Path $folder $file.Name
            Copy-Item -Path $file.FullName -Destination $copy -Force
            $printed = Join-Path $folder ($file.BaseName + ".pdf")
            $pdf = Join-Path $Target ($file.BaseName + ".pdf")
            Remove-Item -Path $pdf -Force -ErrorAction SilentlyContinue
            $watch = [System.Diagnostics.Stopwatch]::StartNew()
            $failure = $null
            $job = Start-Job -ScriptBlock $print -ArgumentList $kind.family, $copy, $printed
            $finished = Wait-Job -Job $job -Timeout $Seconds
            if ($null -eq $finished) {
                $failure = "no answer within $Seconds seconds"
                Stop-Job -Job $job -ErrorAction SilentlyContinue
            } else {
                $said = @(Receive-Job -Job $job -ErrorAction SilentlyContinue -ErrorVariable problems)
                if ($problems) { $failure = ($problems | ForEach-Object { "$_" }) -join "; " }
                if ($said.Count -gt 0 -and -not $report.programs.Contains($kind.family)) {
                    $report.programs[$kind.family] = "$($said[-1])"
                }
            }
            Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
            Stop-Automated $kind.process
            if (Test-Path $printed) {
                Move-Item -Path $printed -Destination $pdf -Force
            }
            $entry = [ordered]@{ file = $file.Name; milliseconds = $watch.ElapsedMilliseconds; written = (Test-Path $pdf) }
            if ($failure) { $entry.error = $failure }
            $report.documents += $entry
            if ($entry.written) {
                Write-Output "ok     $($file.Name): $($watch.ElapsedMilliseconds) ms"
            } else {
                Write-Output "FAILED $($file.Name): $failure"
            }
        }
    }
} finally {
    Remove-Item -Path $work -Recurse -Force -ErrorAction SilentlyContinue
}

$written = @($report.documents | Where-Object { $_.written }).Count
$report | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $Target "microsoft-office.json") -Encoding utf8
Write-Output "$written of $($report.documents.Count) documents printed by Microsoft Office"
foreach ($family in $report.programs.Keys) {
    Write-Output "${family}: $($report.programs[$family])"
}
if ($written -ne $report.documents.Count) { exit 1 }
