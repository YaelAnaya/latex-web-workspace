"""Bounded read of one page's geometry from a PDF produced by our own build."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PyPdfError


class PdfGeometryError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class PageBox:
    """MediaBox of a page in PDF user space (bottom-left origin, points)."""

    llx: float
    lly: float
    urx: float
    ury: float

    @property
    def width(self) -> float:
        return self.urx - self.llx

    @property
    def height(self) -> float:
        return self.ury - self.lly


def read_media_box(pdf: Path, page: int, *, max_bytes: int) -> tuple[PageBox, int]:
    """Return the (inherited) MediaBox of 1-based ``page`` and the page count.

    pypdf resolves only the page tree path to the requested page, and the file size is capped
    before it is opened.
    """
    try:
        if pdf.stat().st_size > max_bytes:
            raise PdfGeometryError("PDF exceeds the size limit")
        with pdf.open("rb") as handle:
            reader = PdfReader(handle, strict=False)
            count = len(reader.pages)
            if not 1 <= page <= count:
                raise PdfGeometryError(f"page {page} is outside 1..{count}")
            box = reader.pages[page - 1].mediabox
            values = (
                float(box.left),
                float(box.bottom),
                float(box.right),
                float(box.top),
            )
    except PdfGeometryError:
        raise
    except (OSError, PyPdfError, ValueError, KeyError, TypeError, RecursionError) as exc:
        raise PdfGeometryError(f"cannot read PDF geometry: {exc}") from exc
    if not all(math.isfinite(v) for v in values):
        raise PdfGeometryError("MediaBox is not finite")
    llx, lly, urx, ury = values
    if urx <= llx or ury <= lly:
        raise PdfGeometryError("MediaBox is empty")
    return PageBox(llx, lly, urx, ury), count


def synctex_to_user_space(
    h: float, v: float, width: float, height: float, media: PageBox
) -> tuple[float, float, float, float]:
    """Convert a SyncTeX box to a PDF user-space box ``(x, y, width, height)``.

    SyncTeX positions are measured from the top-left corner of the TeX page, downwards, in
    big points (1/72 in). TeX writes the page as the MediaBox, so that corner is
    ``(llx, ury)``. For the box printed by ``synctex view``, ``h`` is the left edge, ``v`` is
    the *bottom* edge (baseline plus depth) and ``height`` is height plus depth, so the box
    spans ``[v - height, v]`` downwards-positive, i.e. ``[ury - v, ury - v + height]`` in
    user space. Verified against text positions extracted from the PDF (see test_sync.py).
    A CropBox does not move this origin: it only selects what a viewer shows, and user
    space is absolute.
    """
    x = media.llx + h
    y = media.ury - v
    return x, y, width, height
