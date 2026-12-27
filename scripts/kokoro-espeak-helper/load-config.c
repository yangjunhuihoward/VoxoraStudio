/* SPDX-License-Identifier: GPL-3.0-or-later
 * PE load configuration for the no-CRT x64 helper.
 * https://learn.microsoft.com/en-us/windows/win32/secbp/pe-metadata
 */
#include <windows.h>
#include <intrin.h>

typedef void (*cfg_stub)(void);
extern void cfg_check_default(void);
extern void cfg_dispatch_default(void);

#pragma section(".00cfg", read)
__declspec(allocate(".00cfg")) cfg_stub const __guard_check_icall_fptr = cfg_check_default;
__declspec(allocate(".00cfg")) cfg_stub const __guard_dispatch_icall_fptr = cfg_dispatch_default;
extern const BYTE __guard_fids_table[];
extern const BYTE __guard_fids_count;
extern const BYTE __guard_flags;

const IMAGE_LOAD_CONFIG_DIRECTORY64 _load_config_used = {
    .Size = sizeof(IMAGE_LOAD_CONFIG_DIRECTORY64),
    .GuardCFCheckFunctionPointer = (ULONG_PTR)&__guard_check_icall_fptr,
    .GuardCFDispatchFunctionPointer = (ULONG_PTR)&__guard_dispatch_icall_fptr,
    .GuardCFFunctionTable = (ULONG_PTR)__guard_fids_table,
    .GuardCFFunctionCount = (ULONG_PTR)&__guard_fids_count,
    .GuardFlags = (DWORD)(ULONG_PTR)&__guard_flags,
};

__declspec(noreturn) void __cdecl __report_rangecheckfailure(void)
{
    __fastfail(FAST_FAIL_RANGE_CHECK_FAILURE);
}

