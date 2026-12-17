param([double]$Duty = 0.75)
$ErrorActionPreference = 'Stop'
if ($Duty -lt 0.05 -or $Duty -gt 1) { throw 'Duty must be between 0.05 and 1.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$existing = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object {
    $_.CommandLine -like '*train_seg.py*' -and $_.CommandLine -like '*run7*'
})
if ($existing.Count) { throw "Run 7 is already running (PID $($existing.ProcessId -join ', '))." }
$checkpoint = Join-Path $projectRoot 'train\runs\run7\last.pt'
if (!(Test-Path -LiteralPath $checkpoint)) { throw "Checkpoint missing: $checkpoint" }
$env:PYTHONUNBUFFERED = '1'
$env:PYTHONIOENCODING = 'utf-8'
$env:OMP_NUM_THREADS = '4'
$env:MKL_NUM_THREADS = '4'
$env:OPENBLAS_NUM_THREADS = '1'
$control = Join-Path $projectRoot 'train\runs\run7\resource-control.json'
@{ duty = $Duty } | ConvertTo-Json | Set-Content -LiteralPath $control -Encoding ascii
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$stdout = Join-Path $projectRoot "train\runs\run7_resume_$stamp.log"
$stderr = Join-Path $projectRoot "train\runs\run7_resume_$stamp.err.log"
$arguments = ' -u train/train_seg.py --mix train/mix_v7.json --preset E --max-steps 200000 --min-steps 200000 --patience 1000000' +
    " --resume --duty $Duty --duty-file train/runs/run7/resource-control.json --workers 4 --batch 4 --out train/runs/run7"
# Apply the earlier requested LR restart only until its first checkpoint is saved.
$lastEval = Get-Content -LiteralPath 'train\runs\run7\log.jsonl' -Tail 1 | ConvertFrom-Json
if ($lastEval.step -le 51000) { $arguments += ' --lr-restart 5e-5' }
$process = Start-Process -FilePath (Join-Path $projectRoot 'train\.venv\Scripts\python.exe') -ArgumentList $arguments `
    -WorkingDirectory $projectRoot -RedirectStandardOutput $stdout -RedirectStandardError $stderr -WindowStyle Hidden -PassThru
$process.PriorityClass = 'BelowNormal'
# A Windows venv can launch a second interpreter. Apply priority there too,
# before it spawns data workers, and record that interpreter for status checks.
$trainingProcess = $process
for ($attempt = 0; $attempt -lt 10; $attempt++) {
    $child = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.ParentProcessId -eq $process.Id } | Select-Object -First 1
    if ($child) {
        $trainingProcess = Get-Process -Id $child.ProcessId
        $trainingProcess.PriorityClass = 'BelowNormal'
        break
    }
    if ($process.HasExited) { throw "Training exited during startup; see $stderr" }
    Start-Sleep -Milliseconds 100
}
$record = @{ pid = $trainingProcess.Id; launcherPid = $process.Id; startedAt = (Get-Date).ToString('o'); stdout = $stdout; stderr = $stderr;
    dutyFile = $control; batch = 4; workers = 4; cpuThreads = 4; priority = 'BelowNormal'; targetGpuPercent = '60-80' }
$record | ConvertTo-Json | Set-Content -LiteralPath 'train\runs\run7\active-run.json' -Encoding utf8
$record | ConvertTo-Json
