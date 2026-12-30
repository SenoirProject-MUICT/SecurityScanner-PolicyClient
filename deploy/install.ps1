# Zentra installer for Windows. Needs Docker Desktop with the WSL 2 engine and Linux containers.
# The release workflow fills both values in this file.
$version = '@VERSION@'
$tools = '@TOOLS_IMAGE@'

function Stop-Zentra([string]$Message) { throw "ZENTRA:$Message" }

function Install-Zentra([string[]]$Options) {
  $port = 8080
  if ($env:ZENTRA_PORT) { $port = $env:ZENTRA_PORT }
  for ($i = 0; $i -lt $Options.Count; $i++) {
    switch ($Options[$i]) {
      { $_ -in '--help', '-Help', '-h' } {
        Write-Host @'
.\install.ps1 [--port NUMBER]

Installs Zentra on this computer. Docker Desktop must be running with Linux containers.

  --port NUMBER   open Zentra on http://localhost:NUMBER instead of 8080 (1024 to 65535)
                  (or set $env:ZENTRA_PORT before running)

The helper is installed in %USERPROFILE%\.zentra\bin (set $env:ZENTRA_HOME to use another folder).
Docker stores data, settings and backups in its Linux volumes.
'@
        return
      }
      '--yes' { }
      '--port' { $i++; if ($i -ge $Options.Count) { Stop-Zentra 'Use --port NUMBER.' }; $port = $Options[$i] }
      default { Stop-Zentra "Option $($Options[$i]) is only for Linux servers. Run .\install.ps1 --help." }
    }
  }
  if ("$port" -notmatch '^[0-9]{4,5}$' -or [int]$port -lt 1024 -or [int]$port -gt 65535) {
    Stop-Zentra 'Use a port from 1024 to 65535.'
  }
  $port = [int]$port
  if ($tools -notmatch '^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$') { Stop-Zentra 'Download install.ps1 from a published release.' }
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Stop-Zentra 'Install Docker Desktop and try again.' }
  $context = docker context show
  if ($LASTEXITCODE -ne 0 -or $context -cnotmatch '^[a-zA-Z0-9_.-]+$') {
    Stop-Zentra 'Select a local Docker Desktop context and try again.'
  }
  $endpoint = docker context inspect $context --format '{{.Endpoints.docker.Host}}'
  if ($LASTEXITCODE -ne 0 -or $endpoint -notmatch '^npipe:/+\./pipe/') {
    Stop-Zentra 'Select a local Docker Desktop context and try again.'
  }
  $engine = docker --context $context info --format '{{.OSType}}' 2>$null
  if ($LASTEXITCODE -ne 0) { Stop-Zentra 'Start Docker Desktop and try again.' }
  if ($engine -ne 'linux') { Stop-Zentra 'Switch Docker Desktop to Linux containers and try again.' }
  docker --context $context compose version *> $null
  if ($LASTEXITCODE -ne 0) { Stop-Zentra 'Update Docker Desktop: Docker Compose is missing.' }

  $dir = $env:ZENTRA_HOME
  if (-not $dir) { $dir = Join-Path $env:USERPROFILE '.zentra' }
  $dir = [IO.Path]::GetFullPath($dir).TrimEnd('\')
  if ($dir -notmatch '^[A-Za-z]:\\[^:;%]+$') {
    Stop-Zentra 'Set $env:ZENTRA_HOME to a local drive folder without semicolons or percent signs.'
  }
  $project = 'zentra'
  if ($env:ZENTRA_PROJECT) { $project = $env:ZENTRA_PROJECT }
  if ($project -cnotmatch '^[a-z][a-z0-9]{0,23}$') {
    Stop-Zentra 'ZENTRA_PROJECT must use up to 24 lowercase letters and digits and start with a letter.'
  }

  $volumeName = "${project}_installer"
  $volumeInfo = docker --context $context volume inspect $volumeName 2>$null
  if ($LASTEXITCODE -ne 0) {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        Stop-Zentra "Port $port is in use. Run again with --port and a free port, for example --port 8081."
      }
    }
    docker --context $context volume create --label "org.zentra.installer=$project" $volumeName | Out-Null
    if ($LASTEXITCODE -ne 0) { Stop-Zentra 'Docker could not create the Zentra data volume.' }
    $volumeInfo = docker --context $context volume inspect $volumeName
    if ($LASTEXITCODE -ne 0) { Stop-Zentra 'Docker could not find the Zentra data volume.' }
  }
  $volume = ($volumeInfo -join "`n" | ConvertFrom-Json -ErrorAction Stop) | Select-Object -First 1
  $linuxDir = $volume.Mountpoint
  if ($volume.Driver -ne 'local' -or $volume.Options -or $volume.Labels.'org.zentra.installer' -cne $project -or
      $linuxDir -cnotmatch ('^/[a-zA-Z0-9_./-]+/' + $volumeName + '/_data$')) {
    Stop-Zentra 'The Docker volume name is already in use. Choose a different ZENTRA_PROJECT.'
  }

  # Keep POSIX ownership, file modes and locks on the Linux engine. Compose also sees
  # the volume at its daemon-side path when it bind mounts the signed release files.
  $bin = Join-Path $dir 'bin'
  New-Item -ItemType Directory -Force -Path $bin -ErrorAction Stop | Out-Null
  docker --context $context image inspect $tools *> $null
  if ($LASTEXITCODE -ne 0) {
    docker --context $context pull $tools *> $null
    if ($LASTEXITCODE -ne 0) { Stop-Zentra 'Check the connection to ghcr.io and try again.' }
  }
  $run = @('--context', $context, 'run', '--rm', '--init', '-i', '--log-driver', 'none',
    '-v', '/var/run/docker.sock:/var/run/docker.sock',
    '--mount', "type=volume,source=$volumeName,target=$linuxDir,volume-nocopy",
    '-v', "${bin}:/host-bin", '-e', "ZENTRA_HOME=$linuxDir", '-e', 'ZENTRA_PLATFORM=windows',
    '-e', "ZENTRA_DOCKER_CONTEXT=$context", '-e', "ZENTRA_PROJECT=$project",
    $tools, 'install.mjs', $version, $tools, 'install', '--port', "$port")
  & docker @run
  if ($LASTEXITCODE -ne 0) { throw 'ZENTRA:' }

  # Put the zentra command on the PATH of new terminals.
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($project -eq 'zentra' -and -not $env:ZENTRA_HOME -and -not (($userPath -split ';') -contains $bin)) {
    [Environment]::SetEnvironmentVariable('Path', ((($userPath + '') -replace ';+$', '') + ';' + $bin).TrimStart(';'), 'User')
    Write-Host '  Command      zentra (open a new terminal to use it)'
  } else {
    Write-Host "  Command      $bin\zentra.cmd"
  }
}

try {
  Install-Zentra $args
} catch {
  if ($_.Exception.Message -notlike 'ZENTRA:*') { throw }
  $text = $_.Exception.Message.Substring(7)
  if ($text) { [Console]::Error.WriteLine("Zentra: $text") }
  $global:LASTEXITCODE = 1
  # Leave the shell open when the script was pasted or piped into it.
  if ($MyInvocation.MyCommand.Path) { exit 1 }
}
