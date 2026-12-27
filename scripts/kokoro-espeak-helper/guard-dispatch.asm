; SPDX-License-Identifier: GPL-3.0-or-later
; The Windows loader replaces these fallback slots for CFG-enabled processes.
.code
PUBLIC cfg_check_default
PUBLIC cfg_dispatch_default
cfg_check_default PROC
    ret
cfg_check_default ENDP
cfg_dispatch_default PROC
    jmp rax
cfg_dispatch_default ENDP

END
