#!/usr/bin/env python3
"""Cross-project patient & clinical data cleanup utility for all 6 RIS-Orthanc projects.

Clears patient, encounter, order, report, HL7, AI proposal/QC/follow-up, Orthanc DICOM/MWL,
and LangGraph checkpoint records while preserving RIS users, app_settings, schemas, and .gitkeep.
"""

from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
from dataclasses import dataclass
from pathlib import Path


@dataclass
class ClearMetric:
    """Before/after metric for a cleared or preserved resource."""

    project: str
    target: str
    before: int
    after: int
    note: str = ""


def _connect_sqlite(db_path: Path, *, read_only: bool) -> sqlite3.Connection:
    if read_only:
        uri = f"{db_path.resolve().as_uri()}?mode=ro"
        con = sqlite3.connect(uri, uri=True)
    else:
        con = sqlite3.connect(str(db_path))
        con.execute("PRAGMA busy_timeout = 5000")
    return con


def _table_exists(con: sqlite3.Connection, table_name: str) -> bool:
    row = con.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table_name,),
    ).fetchone()
    return row is not None


def _count_rows(con: sqlite3.Connection, table_name: str) -> int:
    if not _table_exists(con, table_name):
        return 0
    row = con.execute(f'SELECT COUNT(*) FROM "{table_name}"').fetchone()
    return int(row[0]) if row else 0


def _checkpoint_and_vacuum(con: sqlite3.Connection) -> None:
    con.commit()
    prev_isolation = con.isolation_level
    con.isolation_level = None
    try:
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        con.execute("VACUUM")
    finally:
        con.isolation_level = prev_isolation


def clear_ris_db(
    root: Path, *, dry_run: bool, keep_audit_logs: bool
) -> tuple[list[ClearMetric], list[ClearMetric]]:
    """Clear clinical tables in ris/data/ris.db while preserving users and app_settings."""
    db_path = root / "ris" / "data" / "ris.db"
    cleared: list[ClearMetric] = []
    preserved: list[ClearMetric] = []

    if not db_path.exists():
        cleared.append(
            ClearMetric("Project 1 (RIS)", "ris/data/ris.db", 0, 0, "not found (skipped)")
        )
        return cleared, preserved

    # FK-safe deletion order (children before parents)
    tables_to_clear = [
        "follow_up_cases",
        "acquire_check_records",
        "ai_schedule_proposals",
        "ai_drafts",
        "radiology_reports",
        "radiology_orders",
        "encounters",
        "patients",
        "hl7_messages",
    ]
    if not keep_audit_logs:
        tables_to_clear.append("audit_logs")

    preserved_tables = ["users", "app_settings"]
    if keep_audit_logs:
        preserved_tables.append("audit_logs")

    con = _connect_sqlite(db_path, read_only=dry_run)
    try:
        if not dry_run:
            con.execute("PRAGMA foreign_keys = ON")

        for tbl in tables_to_clear:
            before = _count_rows(con, tbl)
            if not dry_run and _table_exists(con, tbl):
                con.execute(f'DELETE FROM "{tbl}"')
                after = _count_rows(con, tbl)
            else:
                after = before if dry_run else 0
            cleared.append(ClearMetric("Project 1 (RIS)", f"ris.db:{tbl}", before, after))

        if not dry_run and _table_exists(con, "sqlite_sequence"):
            placeholders = ",".join("?" for _ in tables_to_clear)
            con.execute(
                f"DELETE FROM sqlite_sequence WHERE name IN ({placeholders})",
                tables_to_clear,
            )

        for tbl in preserved_tables:
            cnt = _count_rows(con, tbl)
            preserved.append(
                ClearMetric("Project 1 (RIS)", f"ris.db:{tbl}", cnt, cnt, "preserved")
            )

        if not dry_run:
            _checkpoint_and_vacuum(con)
    finally:
        con.close()

    return cleared, preserved


def _clear_storage_dir(storage_dir: Path, *, dry_run: bool) -> tuple[int, int]:
    """Remove all stored files/subdirectories except .gitkeep inside an Orthanc files folder."""
    if not storage_dir.exists():
        return 0, 0
    items = [p for p in storage_dir.iterdir() if p.name != ".gitkeep"]
    before = len(items)
    if dry_run:
        return before, before
    for item in items:
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item)
        else:
            item.unlink()
    remaining = len([p for p in storage_dir.iterdir() if p.name != ".gitkeep"])
    return before, remaining


def _clear_worklist_dir(worklist_dir: Path, *, dry_run: bool) -> tuple[int, int]:
    """Remove .wl files inside an Orthanc worklists folder while preserving .gitkeep."""
    if not worklist_dir.exists():
        return 0, 0
    wl_files = [
        p
        for p in worklist_dir.iterdir()
        if p.name != ".gitkeep" and p.is_file() and p.suffix.lower() == ".wl"
    ]
    before = len(wl_files)
    if dry_run:
        return before, before
    for wf in wl_files:
        wf.unlink()
    remaining = len(
        [
            p
            for p in worklist_dir.iterdir()
            if p.name != ".gitkeep" and p.is_file() and p.suffix.lower() == ".wl"
        ]
    )
    return before, remaining


def clear_orthanc_tier(
    root: Path, *, project_label: str, folder_name: str, dry_run: bool
) -> list[ClearMetric]:
    """Clear Orthanc index.sqlite3 (instances, studies), stored DICOM files, and .wl files."""
    metrics: list[ClearMetric] = []
    tier_dir = root / folder_name
    db_path = tier_dir / "orthanc-storage" / "index.sqlite3"
    files_dir = tier_dir / "orthanc-storage" / "files"
    worklists_dir = tier_dir / "worklists"

    if db_path.exists():
        con = _connect_sqlite(db_path, read_only=dry_run)
        try:
            if not dry_run:
                con.execute("PRAGMA foreign_keys = ON")
            for tbl in ("instances", "studies"):
                before = _count_rows(con, tbl)
                if not dry_run and _table_exists(con, tbl):
                    con.execute(f'DELETE FROM "{tbl}"')
                    after = _count_rows(con, tbl)
                else:
                    after = before if dry_run else 0
                metrics.append(
                    ClearMetric(project_label, f"{folder_name}/index.sqlite3:{tbl}", before, after)
                )
            if not dry_run:
                _checkpoint_and_vacuum(con)
        finally:
            con.close()
    else:
        metrics.append(
            ClearMetric(
                project_label, f"{folder_name}/index.sqlite3", 0, 0, "not found (skipped)"
            )
        )

    f_before, f_after = _clear_storage_dir(files_dir, dry_run=dry_run)
    metrics.append(
        ClearMetric(project_label, f"{folder_name}/orthanc-storage/files/*", f_before, f_after)
    )

    w_before, w_after = _clear_worklist_dir(worklists_dir, dry_run=dry_run)
    metrics.append(
        ClearMetric(project_label, f"{folder_name}/worklists/*.wl", w_before, w_after)
    )

    return metrics


def clear_agent_checkpoints(
    root: Path, *, project_label: str, folder_name: str, dry_run: bool
) -> list[ClearMetric]:
    """Dynamically clear all non-sqlite_% tables in an agent checkpoints.db while preserving schema."""
    db_path = root / folder_name / "data" / "checkpoints.db"
    metrics: list[ClearMetric] = []

    if not db_path.exists():
        metrics.append(
            ClearMetric(
                project_label, f"{folder_name}/data/checkpoints.db", 0, 0, "not found (skipped)"
            )
        )
        return metrics

    con = _connect_sqlite(db_path, read_only=dry_run)
    try:
        tables = [
            row[0]
            for row in con.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()
        ]
        if not tables:
            metrics.append(
                ClearMetric(
                    project_label, f"{folder_name}/data/checkpoints.db", 0, 0, "no user tables"
                )
            )
            return metrics

        if not dry_run:
            con.execute("PRAGMA foreign_keys = OFF")

        for tbl in tables:
            before = _count_rows(con, tbl)
            if not dry_run:
                con.execute(f'DELETE FROM "{tbl}"')
                after = _count_rows(con, tbl)
            else:
                after = before
            metrics.append(
                ClearMetric(project_label, f"{folder_name}/checkpoints.db:{tbl}", before, after)
            )

        if not dry_run:
            _checkpoint_and_vacuum(con)
    finally:
        con.close()

    return metrics


def _print_summary(
    cleared: list[ClearMetric],
    preserved: list[ClearMetric],
    *,
    dry_run: bool,
) -> None:
    mode_label = "DRY RUN (no changes written)" if dry_run else "CLEANUP COMPLETE"
    print(f"\n=== {mode_label} ===")
    proj_w = max([len(m.project) for m in cleared + preserved] + [12])
    tgt_w = max([len(m.target) for m in cleared + preserved] + [20])
    header = f"{'Project':<{proj_w}}  {'Target':<{tgt_w}}  {'Before':>8}  {'After':>8}  Note"
    print(header)
    print("-" * len(header))
    for m in cleared:
        after_str = f"{m.after}*" if dry_run else str(m.after)
        print(f"{m.project:<{proj_w}}  {m.target:<{tgt_w}}  {m.before:>8}  {after_str:>8}  {m.note}")
    if preserved:
        print("-" * len(header))
        for m in preserved:
            print(
                f"{m.project:<{proj_w}}  {m.target:<{tgt_w}}  {m.before:>8}  {m.after:>8}  {m.note}"
            )
    if dry_run:
        print("\n* Dry-run mode: 'After' reflects current unmodified counts.")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Clear all patient, study, worklist, and AI workflow checkpoint data across all 6 projects."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent,
        help="Repository root path (defaults to script directory).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Inspect and report counts without modifying any databases or files.",
    )
    parser.add_argument(
        "-y",
        "--yes",
        action="store_true",
        help="Skip interactive confirmation prompt.",
    )
    parser.add_argument(
        "--keep-audit-logs",
        action="store_true",
        help="Preserve ris.db audit_logs rows while clearing clinical tables.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    root = args.root.resolve()

    if not args.dry_run and not args.yes:
        print(
            f"WARNING: This will permanently delete all patient, order, report, DICOM, worklist, "
            f"and AI checkpoint records under:\n  {root}\n"
            f"(RIS users, app_settings, table schemas, and .gitkeep files will be preserved.)"
        )
        try:
            reply = input("Proceed? Type 'y' or 'yes' to continue: ").strip().lower()
        except EOFError:
            reply = ""
        if reply not in {"y", "yes"}:
            print("Aborted. No data was modified.")
            return 1

    cleared: list[ClearMetric] = []
    preserved: list[ClearMetric] = []

    ris_cleared, ris_preserved = clear_ris_db(
        root, dry_run=args.dry_run, keep_audit_logs=args.keep_audit_logs
    )
    cleared.extend(ris_cleared)
    preserved.extend(ris_preserved)

    cleared.extend(
        clear_orthanc_tier(
            root,
            project_label="Project 2 (Orthanc Active)",
            folder_name="orthanc-active",
            dry_run=args.dry_run,
        )
    )
    cleared.extend(
        clear_orthanc_tier(
            root,
            project_label="Project 3 (Orthanc Archive)",
            folder_name="orthanc-archive",
            dry_run=args.dry_run,
        )
    )
    cleared.extend(
        clear_agent_checkpoints(
            root,
            project_label="Project 4 (Order & Access)",
            folder_name="order-access-agent",
            dry_run=args.dry_run,
        )
    )
    cleared.extend(
        clear_agent_checkpoints(
            root,
            project_label="Project 5 (Acquire & Check)",
            folder_name="acquire-check-agent",
            dry_run=args.dry_run,
        )
    )
    cleared.extend(
        clear_agent_checkpoints(
            root,
            project_label="Project 6 (Follow-Up & Close)",
            folder_name="follow-up-close-agent",
            dry_run=args.dry_run,
        )
    )

    _print_summary(cleared, preserved, dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
