@ SuperFreaky "one-finger chords" mod hook (working title) for MiniFreak CM4 firmware 5.0.1.2787.
@
@ Assembled to run at HOOK_ADDR (0x081b9ce0), the first byte past the stock
@ CM4 payload. The stock instruction pair at 0x081601dc
@ (push {r4,r5,lr}; mov r4,r0) is replaced by `b.w hook`.
@
@ 0x081601dc is the note router's keyboard-only entry:
@   r0 = router object, r1 = &{u8 note, u8 velocity, u8 isOn}
@ Only the keybed calls it (0x08134504 and 0x08144ace), so MIDI-in notes never
@ reach this hook.
@
@ When Chord mode is on (chord struct mode byte == 1; 2 means "learning"),
@ a note-on from physical keys F..B of the lowest octave (key 5..11, whatever
@ the Octave setting) sets Chord Length + Offsets via the stock setCtrl and
@ is swallowed. Every other event, and every note-off, goes to the stock code.

        .syntax unified
        .thumb

        .equ HOOK_ADDR,   0x081b9ce0
        .equ RESUME,      0x081601e0   @ ldrb.w r2,[r0,#0x27] after the two moved insns
        .equ SETCTRL,     0x08137e68   @ setCtrl(this, u16 idx, i16 value)
        .equ SETCTRL_THIS_PTR, 0x081ad7f4  @ u32 holding setCtrl's `this`
        .equ CHORD_MODE,  0x10008fe0   @ chord controller 0x10008de4 + 0x1f4 + 8
        .equ KBD_PTR,     0x10000120   @ -> keyboard object; octave (s8) at +0x29
        .equ IDX_LENGTH,  0x13
        .equ IDX_OFFSET0, 0x16

        .text
hook:
        ldrb    r3, [r1, #2]            @ isOn
        cbz     r3, pass_fast           @ note-offs always go through
        push    {r0, r1, r4, r5, r6, lr}
        ldr     r3, =CHORD_MODE
        ldrb    r3, [r3]
        cmp     r3, #1
        bne     pass
        ldr     r3, =KBD_PTR
        ldr     r3, [r3]
        ldrb    r3, [r3, #0x29]         @ octave (signed byte, mod-256 math)
        ldrb    r4, [r1]                @ note = key + 12*octave + 48
        add     r3, r3, r3, lsl #1
        sub     r4, r4, r3, lsl #2      @ key + 48
        subs    r4, r4, #53             @ key - 5  (F = 0)
        uxtb    r4, r4
        cmp     r4, #6
        bhi     pass

        adr     r5, table
        add     r5, r5, r4, lsl #2      @ entry {n, s1, s2, s3}
        ldrb    r6, [r5]                @ n = notes in chord, root included

        @ Chord Length: value = (n-2)*5461 (decodes back to n)
        subs    r2, r6, #2
        movw    r3, #5461
        muls    r2, r3, r2
        movs    r1, #IDX_LENGTH
        ldr     r0, =SETCTRL_THIS_PTR
        ldr     r0, [r0]
        bl      hook + (SETCTRL - HOOK_ADDR)

        @ Chord Offset[i] for i in 0..n-2: value = semitones*258
        movs    r4, #0
1:      adds    r3, r5, r4
        ldrb    r2, [r3, #1]
        movw    r3, #258
        muls    r2, r3, r2
        add     r1, r4, #IDX_OFFSET0
        ldr     r0, =SETCTRL_THIS_PTR
        ldr     r0, [r0]
        bl      hook + (SETCTRL - HOOK_ADDR)
        adds    r4, #1
        subs    r3, r6, #1
        cmp     r4, r3
        blt     1b

        pop     {r0, r1, r4, r5, r6, pc}  @ swallowed: back to the keybed code

pass:
        pop     {r0, r1, r4, r5, r6, lr}
pass_fast:
        push    {r4, r5, lr}            @ relocated from 0x081601dc
        mov     r4, r0                  @ relocated from 0x081601de
        b.w     hook + (RESUME - HOOK_ADDR)

        .ltorg
        .balign 4
table:  @ n, semitones above the root (root itself is implicit)
        .byte 3, 4, 7, 0                @ F   major
        .byte 3, 3, 7, 0                @ F#  minor
        .byte 4, 4, 7, 10               @ G   dominant 7
        .byte 4, 4, 7, 11               @ G#  major 7
        .byte 4, 3, 7, 10               @ A   minor 7
        .byte 3, 3, 6, 0                @ A#  diminished
        .byte 3, 5, 7, 0                @ B   sus4
