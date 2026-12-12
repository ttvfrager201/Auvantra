param([Parameter(Mandatory)][string]$PgBin,[Parameter(Mandatory)][string]$SchemaDirectory,[ValidateRange(1024,65535)][int]$Port=55468)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$lab=Join-Path ([IO.Path]::GetTempPath()) ('auvantra-rollout-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $lab | Out-Null
$pw=[Guid]::NewGuid().ToString('N')
$pwFile=Join-Path $lab 'password'
function Check-Command { if ($LASTEXITCODE -ne 0) { throw "Lab command failed ($LASTEXITCODE)" } }
$expected=@{'00000000000000-initial-schema.sql'='84588FFF60FF3CADCD361C820FE502052F4C5FD5AA273740E0690C5EE59EC813';'00000000000001-auth-schema.sql'='65A4A55BA3248716EB4946A8677BE41C94BC90EAFAA22C0EB95B09908F96FA4F'}
foreach($name in $expected.Keys){if((Get-FileHash (Join-Path $SchemaDirectory $name)).Hash -ne $expected[$name]){throw 'Supabase schema checksum mismatch'}}
$started=$false
$previousPassword=$env:PGPASSWORD
$previousUrl=$env:RUNTIME_SUPABASE_URL
Push-Location $root
try{
 [IO.File]::WriteAllText($pwFile,$pw)
 & (Join-Path $PgBin 'initdb') -D "$lab/cluster" -U postgres --pwfile=$pwFile --auth=scram-sha-256 --encoding=UTF8 --no-locale
 Check-Command
 & (Join-Path $PgBin 'pg_ctl') -D "$lab/cluster" -l "$lab/server.log" -o "-h 127.0.0.1 -p $Port -c wal_level=logical" -w start
 Check-Command
 $started=$true
 $env:PGPASSWORD=$pw
 $env:RUNTIME_SUPABASE_URL="postgresql://postgres:${pw}@127.0.0.1:$Port/postgres"
 $sql=Join-Path $PgBin 'psql'
 $options=@('-X','-w','-h','127.0.0.1','-p',"$Port",'-U','postgres','-d','postgres','-q','-v','ON_ERROR_STOP=1')
 & $sql @options -c 'create role supabase_admin'
 Check-Command
 foreach($name in ($expected.Keys | Sort-Object)){ & $sql @options -f (Join-Path $SchemaDirectory $name); Check-Command }
 & $sql @options -c 'alter table auth.users add column email_confirmed_at timestamptz'
 Check-Command
 foreach($file in (Get-ChildItem supabase/migrations/*.sql | Sort-Object Name)){ & $sql @options -f $file.FullName; Check-Command }
 npm.cmd run test:runtime:rls
 Check-Command
}finally{
 if($started){ & (Join-Path $PgBin 'pg_ctl') -D "$lab/cluster" -m fast -w stop }
 $env:RUNTIME_SUPABASE_URL=$previousUrl
 $env:PGPASSWORD=$previousPassword
 if(Test-Path -LiteralPath $pwFile){Remove-Item -LiteralPath $pwFile}
 Pop-Location
}
