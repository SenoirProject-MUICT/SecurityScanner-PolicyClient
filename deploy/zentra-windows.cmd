@echo off
rem Zentra server command
setlocal DisableDelayedExpansion
if not exist "%~dp0zentra-release.cmd" (
  echo Run the Zentra installer to restore its release settings. 1>&2
  exit /b 1
)
call "%~dp0zentra-release.cmd"
set "zhome=@HOME@"
set "project=@PROJECT@"
set "context=@CONTEXT@"
where docker >nul 2>&1
if errorlevel 1 (echo Install Docker Desktop and try again. 1>&2 & exit /b 1)
docker --context "%context%" info >nul 2>&1
if errorlevel 1 (echo Start Docker Desktop and try again. 1>&2 & exit /b 1)
set "storage="
if /i "%~1"=="backup" goto :storage
if /i "%~1"=="update" goto :storage
goto :run
:storage
docker --context "%context%" volume inspect "%project%_storage" >nul 2>&1
if not errorlevel 1 set "storage=--mount type=volume,source=%project%_storage,target=/mnt/zentra-storage,readonly"
:run
docker --context "%context%" run --rm --init -i --log-driver none -v /var/run/docker.sock:/var/run/docker.sock --mount "type=volume,source=%project%_installer,target=%zhome%,volume-nocopy" -v "%~dp0.:/host-bin" -e "ZENTRA_HOME=%zhome%" -e ZENTRA_PLATFORM=windows -e "ZENTRA_PROJECT=%project%" %storage% "%tools%" install.mjs "%version%" "%tools%" command %*
exit /b %errorlevel%
