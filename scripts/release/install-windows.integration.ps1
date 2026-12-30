# Runs under Windows PowerShell and PowerShell 7 without a Docker daemon.
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\..'
$temp = Join-Path $env:TEMP ('zentra-install-' + [Guid]::NewGuid())
$install = Join-Path $temp 'install.ps1'
$tools = 'ghcr.io/example/zentra/tools@sha256:' + ('a' * 64)
$mock = @{
  VolumeExists = $false
  Remote = $false
  FailRun = $false
  Calls = [System.Collections.Generic.List[object]]::new()
}

function Assert-True($Value, [string]$Message) {
  if (-not $Value) { throw $Message }
}

# Bind the mock state to the test even when Docker is called from the installer's script scope.
$dockerMock = {
  $mock.Calls.Add($args)
  $global:LASTEXITCODE = 0
  switch -Wildcard ($args -join ' ') {
    'context show' { 'desktop-linux' }
    'context inspect desktop-linux *' {
      if ($mock.Remote) { 'ssh://remote' } else { 'npipe:////./pipe/dockerDesktopLinuxEngine' }
    }
    '--context desktop-linux info *' { 'linux' }
    '--context desktop-linux compose version' { 'Docker Compose' }
    '--context desktop-linux volume inspect kan169test_installer' {
      if ($mock.VolumeExists) {
        '[{"Driver":"local","Options":null,"Labels":{"org.zentra.installer":"kan169test"},"Mountpoint":"/var/lib/docker/volumes/kan169test_installer/_data"}]'
      } else { $global:LASTEXITCODE = 1 }
    }
    '--context desktop-linux volume create *' { $mock.VolumeExists = $true }
    '--context desktop-linux image inspect *' { $global:LASTEXITCODE = 1 }
    '--context desktop-linux pull *' { }
    '--context desktop-linux run *' { if ($mock.FailRun) { $global:LASTEXITCODE = 9 } }
    default { throw "Unexpected Docker call: $args" }
  }
}.GetNewClosure()
Set-Item Function:docker $dockerMock

function Get-NetTCPConnection { return }

try {
  $render = Join-Path $root 'scripts/release/install-script.mjs'
  $template = Join-Path $root 'deploy/install.ps1'
  node $render --version 1.4.0 --tools $tools --template $template --out $install
  Assert-True ($LASTEXITCODE -eq 0) 'Could not render the PowerShell installer.'
  $env:ZENTRA_HOME = Join-Path $temp 'User folder'
  $env:ZENTRA_PROJECT = 'kan169test'
  $env:ZENTRA_PORT = '18125'

  & $install
  Assert-True ($LASTEXITCODE -eq 0) 'The rendered installer failed.'
  $run = $mock.Calls[$mock.Calls.Count - 1]
  Assert-True ($run -contains 'type=volume,source=kan169test_installer,target=/var/lib/docker/volumes/kan169test_installer/_data,volume-nocopy') 'The daemon-side volume path was lost.'
  $bin = Join-Path ([IO.Path]::GetFullPath($env:ZENTRA_HOME)) 'bin'
  Assert-True ($run -contains "${bin}:/host-bin") 'The Windows helper path with a space was lost.'
  Assert-True ($run -contains 'ZENTRA_PLATFORM=windows') 'Wrong tools platform.'
  Assert-True ($run[-1] -eq '18125' -and $run[-2] -eq '--port') 'Wrong local port.'
  Assert-True ($run -contains $tools) 'The pinned tools image was lost.'

  $mock.FailRun = $true
  & $install
  Assert-True ($LASTEXITCODE -eq 1) 'A tools failure must fail the installer.'
  $mock.Calls.Clear()
  $mock.Remote = $true
  & $install
  Assert-True ($LASTEXITCODE -eq 1 -and $mock.Calls.Count -eq 2) 'Remote contexts must be refused before contacting the engine.'
} finally {
  Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
}

# The last scenario intentionally leaves LASTEXITCODE at 1. Return the test result to CI.
Write-Host 'Installer success and failure-path assertions passed.'
exit 0
