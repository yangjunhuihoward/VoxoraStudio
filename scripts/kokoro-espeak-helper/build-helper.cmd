@echo off
setlocal
rem Run in an x64 Visual Studio Build Tools developer prompt.
cl /nologo /std:c17 /W4 /WX /O2 /GS /Zl /guard:cf /c "%~dp0espeak-ipa.c" /Fo"espeak-ipa.obj"
if errorlevel 1 exit /b 1
cl /nologo /std:c17 /W4 /WX /O2 /GS /Zl /guard:cf /c "%~dp0load-config.c" /Fo"load-config.obj"
if errorlevel 1 exit /b 1
ml64 /nologo /c /Fo"guard-dispatch.obj" "%~dp0guard-dispatch.asm"
if errorlevel 1 exit /b 1
link /nologo /NODEFAULTLIB /ENTRY:helper_start /SUBSYSTEM:CONSOLE /MACHINE:X64 /Brepro /GUARD:CF /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT /INCREMENTAL:NO /MAP:espeak-ipa.map /VERBOSE:LIB /OUT:espeak-ipa.exe espeak-ipa.obj load-config.obj guard-dispatch.obj kernel32.lib shell32.lib
exit /b %errorlevel%
