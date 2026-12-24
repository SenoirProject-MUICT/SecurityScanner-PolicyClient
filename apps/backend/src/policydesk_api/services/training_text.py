"""Make invisible characters in untrusted file text visible.

File text comes from files attackers can write. Zero-width characters, bidirectional controls and
Unicode "tag" characters hide instructions from people while a model still reads them, so the API
shows each one as a code point (for example `⟨U+200B⟩`) and decodes hidden tag text separately.
Line numbers stay valid: only characters that are not `\\n`, `\\r` or `\\t` are replaced, and a
replaced line separator (U+2028, U+0085) never counts as a line break in the marked text.
"""

import unicodedata
from dataclasses import dataclass

_KEPT_CONTROLS = {"\n", "\r", "\t"}
_INVISIBLE_CATEGORIES = {"Cc", "Cf", "Co", "Cs", "Zl", "Zp", "Zs"}
# Not format characters in Unicode, but they render as nothing.
_BLANKS = {0x115F, 0x1160, 0x2800, 0x3164, 0xFFA0}
_TAG_FIRST, _TAG_LAST = 0xE0000, 0xE007F


def _is_invisible(char: str) -> bool:
    if char in _KEPT_CONTROLS or char == " ":
        return False
    code = ord(char)
    if code in _BLANKS or 0xFE00 <= code <= 0xFE0F or 0xE0100 <= code <= 0xE01EF:
        return True
    return unicodedata.category(char) in _INVISIBLE_CATEGORIES


@dataclass(frozen=True)
class VisibleText:
    text: str
    invisible_count: int
    hidden_text: str | None


def make_visible(text: str) -> VisibleText:
    shown: list[str] = []
    hidden: list[str] = []
    count = 0
    for char in text:
        if not _is_invisible(char):
            shown.append(char)
            continue
        count += 1
        shown.append(f"⟨U+{ord(char):04X}⟩")
        code = ord(char)
        if _TAG_FIRST + 0x20 <= code <= _TAG_FIRST + 0x7E:
            hidden.append(chr(code - _TAG_FIRST))
    return VisibleText("".join(shown), count, "".join(hidden) or None)
