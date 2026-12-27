/* SPDX-License-Identifier: GPL-3.0-or-later
 * Standalone UTF-8 text to eSpeak NG IPA utility using Windows system APIs.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>

typedef int (__cdecl *initialise_fn)(int, int, const char *, int);
typedef int (__cdecl *select_voice_fn)(const char *);
typedef const char *(__cdecl *phonemes_fn)(const void **, int, int);

static WCHAR executable[MAX_PATH];
static char data[MAX_PATH * 4];
static char input[65537];

static BOOL write_all(HANDLE out, const char *text, DWORD size)
{
    while (size) {
        DWORD written;
        if (!WriteFile(out, text, size, &written, NULL) || !written)
            return FALSE;
        text += written;
        size -= written;
    }
    return TRUE;
}

static DWORD convert(LPWSTR directory)
{
    static const WCHAR extension[] = L"\\espeak-ng.dll";
    DWORD length = GetModuleFileNameW(NULL, executable, ARRAYSIZE(executable));
    DWORD end = length;
    DWORD bytes = 0;
    HMODULE module;
    initialise_fn initialise;
    select_voice_fn select_voice;
    phonemes_fn phonemes;
    HANDLE source;
    HANDLE output;
    const void *cursor;

    if (!length || length >= ARRAYSIZE(executable))
        return 3;
    while (end && executable[end - 1] != L'\\')
        --end;
    if (!end || end - 1 + ARRAYSIZE(extension) > ARRAYSIZE(executable))
        return 3;
    for (DWORD index = 0; index < ARRAYSIZE(extension); ++index)
        executable[end - 1 + index] = extension[index];
    module = LoadLibraryExW(executable, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!module)
        return 3;

    initialise = (initialise_fn)GetProcAddress(module, "espeak_Initialize");
    select_voice = (select_voice_fn)GetProcAddress(module, "espeak_SetVoiceByName");
    phonemes = (phonemes_fn)GetProcAddress(module, "espeak_TextToPhonemes");
    if (!initialise || !select_voice || !phonemes ||
        !WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, directory, -1, data, sizeof(data), NULL, NULL) ||
        initialise(2, 0, data, 0x8000) <= 0 || select_voice("en-us"))
        return 3;

    source = GetStdHandle(STD_INPUT_HANDLE);
    output = GetStdHandle(STD_OUTPUT_HANDLE);
    while (bytes < sizeof(input)) {
        DWORD count;
        if (!ReadFile(source, input + bytes, (DWORD)sizeof(input) - bytes, &count, NULL)) {
            DWORD error = GetLastError();
            if (error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF)
                break;
            return 4;
        }
        if (!count)
            break;
        bytes += count;
    }
    if (!bytes || bytes == sizeof(input))
        return 4;
    for (DWORD index = 0; index < bytes; ++index)
        if (input[index] == '\0')
            return 4;
    input[bytes] = '\0';
    cursor = input;
    while (cursor && *(const char *)cursor) {
        const void *before = cursor;
        const char *ipa = phonemes(&cursor, 1, 2);
        if (!ipa || cursor == before || !write_all(output, ipa, (DWORD)lstrlenA(ipa)) ||
            !write_all(output, "\n", 1))
            return 5;
    }
    return 0;
}

void WINAPI helper_start(void)
{
    static const char usage[] = "Usage: espeak-ipa.exe DATA_DIRECTORY < text.txt\r\n";
    int argc;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    DWORD code;

    if (!argv || argc != 2) {
        write_all(GetStdHandle(STD_ERROR_HANDLE), usage, (DWORD)sizeof(usage) - 1);
        ExitProcess(2);
    }
    code = convert(argv[1]);
    LocalFree(argv);
    ExitProcess(code);
}

