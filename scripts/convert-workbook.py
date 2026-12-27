"""Convert a Google Drive XLSX export to an import file without including passwords."""

import argparse
from datetime import datetime, timedelta
import json
from pathlib import Path
import posixpath
import re
from xml.etree import ElementTree
from zipfile import ZipFile


def workbook_rows(path):
    with ZipFile(path) as archive:
        def xml(name):
            return ElementTree.fromstring(archive.read(name))

        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ["".join(node.itertext()) for node in xml("xl/sharedStrings.xml")]
        links = {
            link.get("Id"): link.get("Target")
            for link in xml("xl/_rels/workbook.xml.rels")
        }
        for sheet in xml("xl/workbook.xml").find("{*}sheets"):
            link_id = next(value for key, value in sheet.attrib.items() if key.endswith("}id"))
            target = links[link_id]
            sheet_path = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
            rows = []
            headings = {}
            for row in xml(sheet_path).findall(".//{*}row"):
                values = {}
                for cell in row.findall("{*}c"):
                    column = re.match("[A-Z]+", cell.get("r")).group()
                    value = cell.findtext("{*}v")
                    cell_type = cell.get("t")
                    if cell_type == "s":
                        value = strings[int(value)]
                    elif cell_type == "inlineStr":
                        value = "".join(cell.find("{*}is").itertext())
                    elif cell_type == "b":
                        value = value == "1"
                    elif value is not None and cell_type in (None, "n"):
                        value = float(value)
                        if value.is_integer():
                            value = int(value)
                    if value is not None:
                        values[column] = value
                if row.get("r") == "1":
                    headings = values
                elif values:
                    rows.append({headings[column]: value for column, value in values.items() if column in headings})
            yield sheet.get("name"), rows


def date_value(value, timestamp=False):
    if not value:
        return ""
    if isinstance(value, (int, float)):
        date = datetime(1899, 12, 30) + timedelta(days=value)
        return date.isoformat(timespec="seconds") if timestamp else date.date().isoformat()
    return str(value) if timestamp else str(value)[:10]


def get_dates(value, start_date):
    if not value:
        return [start_date] if start_date else []
    if isinstance(value, (int, float)):
        return [date_value(value)]
    try:
        dates = json.loads(value)
        if isinstance(dates, list):
            return sorted({date_value(day) for day in dates if day})
    except json.JSONDecodeError:
        pass
    return sorted({date_value(day.strip()) for day in value.split(",") if day.strip()})


def string(value):
    return str(value) if value is not None else ""


def client(row):
    start = date_value(row.get("Start Date"))
    return {
        "clientId": string(row["Client ID"]),
        "parentName": string(row.get("Parent Name")),
        "contactNumber": string(row.get("Active Contact Number")).lstrip("'"),
        "childName": string(row.get("Child Name")),
        "childAge": float(row.get("Child Age") or 0),
        "startDate": start,
        "planDays": int(row.get("Plan Days") or 0),
        "sessionsAttended": int(row.get("Sessions Attended") or 0),
        "status": row.get("Status") or "Active",
        "notes": string(row.get("Notes")),
        "createdAt": date_value(row.get("Created At"), True),
        "updatedAt": date_value(row.get("Updated At"), True),
        "sessionDates": get_dates(row.get("Session Dates"), start),
        "gender": string(row.get("Gender")),
        "parentInstagramId": string(row.get("Parent Instagram ID")),
        "paidAmount": float(row["Paid Amount"]) if row.get("Paid Amount") not in (None, "") else None,
    }


def attendance(row):
    return {
        "attendanceId": string(row["Attendance ID"]),
        "clientId": string(row.get("Client ID")),
        "parentName": string(row.get("Parent Name")),
        "childName": string(row.get("Child Name")),
        "attendanceDate": date_value(row.get("Attendance Date")),
        "notes": string(row.get("Notes")),
        "recordedAt": date_value(row.get("Recorded At"), True),
        "status": "Absent" if row.get("Status") == "Absent" else "Present",
    }


def payment(row):
    return {
        "paymentId": string(row["Payment ID"]),
        "paymentDate": date_value(row.get("Payment Date")),
        "clientId": string(row.get("Client ID")),
        "parentName": string(row.get("Parent Name")),
        "childName": string(row.get("Child Name")),
        "amount": float(row.get("Amount") or 0),
        "notes": string(row.get("Notes")),
        "createdAt": date_value(row.get("Created At"), True),
    }


def expense(row):
    return {
        "expenseId": string(row["Expense ID"]),
        "expenseDate": date_value(row.get("Expense Date")),
        "description": string(row.get("Description")),
        "amount": float(row.get("Amount") or 0),
        "notes": string(row.get("Notes")),
        "createdAt": date_value(row.get("Created At"), True),
    }


def user(row):
    return {
        "email": string(row["Email"]).strip().lower(),
        "name": string(row.get("Name")),
        "role": "Admin" if row.get("Role") == "Admin" else "Teacher",
        "active": row.get("Active") is True or string(row.get("Active")).lower() == "true",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    sheets = dict(workbook_rows(args.workbook))
    snapshot = {"format": "strokes-sheet-v1"}
    for key, (sheet, identifier, transform) in {
        "clients": ("Clients", "Client ID", client),
        "attendance": ("Attendance", "Attendance ID", attendance),
        "payments": ("Payments", "Payment ID", payment),
        "expenses": ("Expenses", "Expense ID", expense),
        "users": ("Allowed Users", "Email", user),
    }.items():
        snapshot[key] = [transform(row) for row in sheets[sheet] if row.get(identifier)]
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(snapshot, output, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(", ".join(f"{len(rows)} {key}" for key, rows in snapshot.items() if isinstance(rows, list)))


if __name__ == "__main__":
    main()
