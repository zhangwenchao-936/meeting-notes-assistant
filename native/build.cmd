@echo off
setlocal
cd /d "%~dp0.."
if exist ".toolchain\cargo\bin\cargo.exe" (
  set "PATH=%CD%\.toolchain\cargo\bin;%PATH%"
  set "RUSTUP_HOME=%CD%\.toolchain\rustup"
  set "CARGO_HOME=%CD%\.toolchain\cargo"
)
cargo build --locked --release --manifest-path native\Cargo.toml || exit /b 1
if not exist bin mkdir bin
copy /y native\target\release\meeting-capture.exe bin\meeting-capture.exe
