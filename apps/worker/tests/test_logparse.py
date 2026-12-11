"""Log parsing on literal log text (no TeX needed)."""

from __future__ import annotations

from pathlib import Path

from latex_worker.logparse import parse_log

SRC = Path("/jobs/abc/src")
FILES = {"main.tex", "chapters/intro.tex", "refs.bib"}


def parse(text: str):
    return parse_log(text, src_root=SRC, manifest_paths=FILES)


def test_file_line_error_with_context() -> None:
    text = (
        "(./main.tex\n"
        "./main.tex:4: Undefined control sequence.\n"
        "l.4 \\undefinedcommand\n"
        "                     {x}\n"
        "\n"
        "./main.tex:4:  ==> Fatal error occurred, no output PDF file produced!\n"
    )
    (diag,) = parse(text)
    assert (diag.severity, diag.path, diag.line) == ("error", "main.tex", 3)
    assert diag.message == "Undefined control sequence."
    assert "l.4 \\undefinedcommand" in diag.raw


def test_absolute_scratch_path_and_included_file() -> None:
    (diag,) = parse("/jobs/abc/src/chapters/intro.tex:12: Missing $ inserted.\n")
    assert (diag.path, diag.line) == ("chapters/intro.tex", 11)


def test_error_in_a_package_has_no_position() -> None:
    text = "/usr/share/texlive/tex/latex/hyperref/hyperref.sty:100: Package hyperref Error: x.\n"
    (diag,) = parse(text)
    assert diag.path is None and diag.line is None
    assert "hyperref" in diag.message


def test_path_outside_manifest_or_traversal_is_not_mapped() -> None:
    for name in ("../secret.tex", "/etc/passwd.tex", "/jobs/abc/out/main.tex", "nope.tex"):
        (diag,) = parse(f"{name}:3: Boom.\n")
        assert diag.path is None and diag.line is None, name


def test_line_never_without_path() -> None:
    (diag,) = parse("! LaTeX Error: File `x.sty' not found.\n\nl.3 \\usepackage{x}\n")
    assert diag.path is None and diag.line is None
    assert diag.severity == "error"
    assert "x.sty" in diag.message


def test_latex_warning_uses_current_file_from_the_open_paren_stack() -> None:
    text = (
        "(./main.tex (/usr/share/texlive/article.cls)\n"
        "(./chapters/intro.tex\n"
        "LaTeX Warning: Reference `a' on page 1 undefined on input line 7.\n"
        ")\n"
        "LaTeX Warning: Reference `b' on page 1 undefined on input line 30.\n"
    )
    first, second = parse(text)
    assert (first.path, first.line) == ("chapters/intro.tex", 6)
    assert (second.path, second.line) == ("main.tex", 29)


def test_warning_in_package_file_has_no_position() -> None:
    text = (
        "(./main.tex (/usr/share/texlive/foo.sty\n"
        "Package foo Warning: Something odd on input line 5.\n"
    )
    (diag,) = parse(text)
    assert diag.path is None and diag.line is None


def test_multiline_package_warning_is_joined() -> None:
    text = (
        "(./main.tex\n"
        "Package natbib Warning: Citation `k' on page 1 undefined\n"
        "(natbib)                on input line 9.\n"
    )
    (diag,) = parse(text)
    assert "Citation `k' on page 1 undefined on input line 9." in diag.message
    assert (diag.path, diag.line) == ("main.tex", 8)


def test_boxes() -> None:
    text = (
        "(./main.tex\n"
        "Overfull \\hbox (3.3pt too wide) in paragraph at lines 6--8\n"
        "\\OT1/cmr/m/n/10 m n o (unbalanced\n"
        "\n"
        "Underfull \\hbox (badness 10000) detected at line 12\n"
        "LaTeX Warning: Label `x' multiply defined on input line 20.\n"
    )
    over, under, label = parse(text)
    assert (over.severity, over.path, over.line) == ("warning", "main.tex", 5)
    assert (under.path, under.line) == ("main.tex", 11)
    # the unbalanced paren inside the box dump must not have pushed a bogus file
    assert (label.path, label.line) == ("main.tex", 19)


def test_unlocatable_box_has_no_position() -> None:
    (diag,) = parse("Overfull \\hbox (1pt too wide) has occurred while \\output is active\n")
    assert diag.path is None and diag.line is None


def test_bibtex_and_biber() -> None:
    text = (
        "Illegal end of database file---line 2 of file refs.bib\n"
        " : @article{bad, title={x\n"
        'Warning--I didn\'t find a database entry for "nokey"\n'
        "I couldn't open database file nothere.bib\n"
        "WARN - Duplicate entry key 'k' in file 'refs.bib', skipping ...\n"
        "ERROR - BibTeX subsystem: /tmp/x/refs.bib_xyz.utf8, line 5, syntax error\n"
    )
    err, warn, cant, bw, be = parse(text)
    assert (err.source, err.path, err.line) == ("bibtex", "refs.bib", 1)
    assert err.message == "Illegal end of database file"
    assert (warn.severity, warn.source, warn.path) == ("warning", "bibtex", None)
    assert cant.severity == "error"
    assert (bw.source, bw.severity) == ("biber", "warning")
    assert (be.source, be.severity, be.path, be.line) == ("biber", "error", None, None)


def test_only_the_last_latexmk_run_counts() -> None:
    text = (
        "Run number 1 of rule 'pdflatex'\n"
        "(./main.tex\n"
        "LaTeX Warning: Reference `x' on page 1 undefined on input line 4.\n"
        ")\n"
        "Run number 1 of rule 'bibtex /o/main'\n"
        'Warning--I didn\'t find a database entry for "k"\n'
        "Run number 2 of rule 'pdflatex'\n"
        "(./main.tex\n"
        "Overfull \\hbox (1pt too wide) in paragraph at lines 9--9\n"
    )
    messages = [d.message for d in parse(text)]
    assert not any("Reference" in m for m in messages)
    assert any("database entry" in m for m in messages)
    assert any(m.startswith("Overfull") for m in messages)


def test_duplicates_removed_and_bounded() -> None:
    text = "./main.tex:4: Boom.\n" * 5
    assert len(parse(text)) == 1
    many = "".join(f"./main.tex:{i}: Boom {i}.\n" for i in range(1, 2000))
    assert len(parse(many)) == 500


def test_empty_and_garbage() -> None:
    assert parse("") == []
    assert parse("\x00\x01 garbage ((( )))\n:::\n") == []
