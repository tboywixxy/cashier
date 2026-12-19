# Runs against a new temporary PostgreSQL cluster; never reads the app's .env files.
$ErrorActionPreference = 'Stop'
$bin = 'C:\Program Files\PostgreSQL\18\bin'
$root = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('cashier-pg-isolated-' + [guid]::NewGuid().ToString('N'))))
$allowed = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\cashier-pg-isolated-'
if (-not $root.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe temporary directory' }
$data = Join-Path $root 'data'; $started = $false
$oldPassword = $env:PGPASSWORD; $oldHost = $env:PGHOST; $oldHostAddr = $env:PGHOSTADDR; $oldPort = $env:PGPORT; $oldUser = $env:PGUSER
$oldService = $env:PGSERVICE; $oldOptions = $env:PGOPTIONS; $oldSsl = $env:PGSSLMODE
New-Item -ItemType Directory -Path $root | Out-Null
try {
  $secret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
  $pwFile = Join-Path $root 'password.txt'
  [IO.File]::WriteAllText($pwFile,$secret,[Text.UTF8Encoding]::new($false))
  $ErrorActionPreference = 'Continue'
  & "$bin\initdb.exe" -D $data -U postgres -A scram-sha-256 "--pwfile=$pwFile" --no-instructions 2>&1 | Out-File -FilePath (Join-Path $root 'init.log')
  $initExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($initExit -ne 0) { throw 'PostgreSQL initdb failed in isolated directory' }
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
  $listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
  $env:PGPASSWORD=$secret; $env:PGHOST='127.0.0.1'; $env:PGHOSTADDR='127.0.0.1'; $env:PGPORT="$port"; $env:PGUSER='postgres'
  $env:PGSERVICE=$null; $env:PGOPTIONS=$null; $env:PGSSLMODE='disable'
  $log = Join-Path $root 'server.log'
  $startArgs = "start -D `"$data`" -l `"$log`" -o `"-h 127.0.0.1 -p $port`" -w"
  $start = Start-Process -FilePath "$bin\pg_ctl.exe" -ArgumentList $startArgs -WindowStyle Hidden -PassThru
  $start.WaitForExit()
  if ($start.ExitCode -ne 0) { $started = Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'); if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 12 }; throw 'Could not start isolated PostgreSQL' }
  $started = $true
  function Run-Sql([string]$Path) {
    & "$bin\psql.exe" -X -q -v ON_ERROR_STOP=1 -d postgres -f $Path
    if ($LASTEXITCODE -ne 0) { throw "SQL failed: $([IO.Path]::GetFileName($Path))" }
  }
  $testDir = Join-Path $PSScriptRoot '..\tests\postgres'
  Run-Sql (Join-Path $testDir 'bootstrap.sql')
  foreach ($file in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..\supabase\migrations') -Filter '*.sql' | Sort-Object Name) { Run-Sql $file.FullName }
  Write-Output 'All migrations including 021 applied to isolated PostgreSQL 18.'
  Run-Sql (Join-Path $testDir 'fixture.sql')
  Run-Sql (Join-Path $testDir 'checks.sql')
  Write-Output 'Dated balance, exact retry, and changed-payload rejection passed.'
  function Start-Session([string]$Name,[string]$Sql) {
    $path=Join-Path $root "$Name.sql"; $out=Join-Path $root "$Name.out"; $err=Join-Path $root "$Name.err"
    [IO.File]::WriteAllText($path,$Sql,[Text.UTF8Encoding]::new($false))
    $proc=Start-Process -FilePath "$bin\psql.exe" -ArgumentList "-X -q -v ON_ERROR_STOP=1 -d postgres -f `"$path`"" -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru
    $null = $proc.Handle # Keep the process handle open so ExitCode remains available.
    return @{ Process=$proc; Err=$err }
  }
  function Wait-ForFirstTransaction([System.Diagnostics.Process]$Process) {
    # The first session must be holding its transaction open before its rival starts.
    for ($attempt=0; $attempt -lt 100; $attempt++) {
      $sleeping = (& "$bin\psql.exe" -X -q -t -A -d postgres -c "select exists(select 1 from pg_stat_activity where application_name='cashier-isolation-test' and wait_event='PgSleep')").Trim()
      if ($sleeping -eq 't') { return }
      if ($Process.HasExited) { throw 'First transaction exited before reaching the concurrency barrier' }
      Start-Sleep -Milliseconds 100
    }
    throw 'First transaction did not reach the concurrency barrier'
  }
  $prefix="begin; set application_name='cashier-isolation-test'; set role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false); "
  $one="select public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000021',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000006',60,'RACE-ONE','');"
  $two="select public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000022',(select id from public.test_refs where name='assignment2'),'2026-12-21',null,'00000000-0000-4000-8000-000000000006',60,'RACE-TWO','');"
  $first=Start-Session 'race1' ($prefix+$one+' select pg_sleep(5); commit;')
  Wait-ForFirstTransaction $first.Process
  $second=Start-Session 'race2' ($prefix+$two+' commit;')
  $first.Process.WaitForExit(); $second.Process.WaitForExit()
  if ($first.Process.ExitCode -ne 0 -or $second.Process.ExitCode -eq 0 -or -not ((Get-Content -Raw -LiteralPath $second.Err) -match 'Insufficient available balance for this business date')) {
    Write-Output "First process exit: $($first.Process.ExitCode); second process exit: $($second.Process.ExitCode)"
    Get-Content -LiteralPath $first.Err; Get-Content -LiteralPath $second.Err
    throw 'Concurrent over-allocation test failed'
  }
  $retry="select public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000023',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000006',10,'RACE-RETRY','');"
  $first=Start-Session 'retry1' ($prefix+$retry+' select pg_sleep(5); commit;')
  Wait-ForFirstTransaction $first.Process
  $second=Start-Session 'retry2' ($prefix+$retry+' commit;')
  $first.Process.WaitForExit(); $second.Process.WaitForExit()
  if ($first.Process.ExitCode -ne 0 -or $second.Process.ExitCode -ne 0) { throw 'Concurrent identical retries failed' }
  Run-Sql (Join-Path $testDir 'verify.sql')
  Write-Output 'Independent concurrent allocations and simultaneous identical retries passed; final balance 30.00.'
} finally {
  if ($started) {
    $stop=Start-Process -FilePath "$bin\pg_ctl.exe" -ArgumentList "stop -D `"$data`" -m fast -w" -WindowStyle Hidden -PassThru
    $stop.WaitForExit()
    if ($stop.ExitCode -eq 0) { $started=$false } else { Write-Warning 'Could not stop isolated PostgreSQL; temporary files retained.' }
  }
  $env:PGPASSWORD=$oldPassword; $env:PGHOST=$oldHost; $env:PGHOSTADDR=$oldHostAddr; $env:PGPORT=$oldPort; $env:PGUSER=$oldUser
  $env:PGSERVICE=$oldService; $env:PGOPTIONS=$oldOptions; $env:PGSSLMODE=$oldSsl
  if (-not $started -and $root.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $root)) { Remove-Item -LiteralPath $root -Recurse -Force }
}
