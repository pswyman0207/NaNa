"""Evidence for an explicitly unknown native website dispatch."""
import ctypes
from ctypes import wintypes
from hashlib import sha256
import json
import re
from uuid import UUID


RECEIPT = "website-unknown.json"
WITNESS = "website-owner-witness.json"
FIELDS = {"version", "boot", "pid", "process_creation", "lease_token", "instance",
          "request_id", "dispatch_token", "graph_hash", "result"}


def boot_identity():
    query = ctypes.WinDLL("ntdll").NtQuerySystemInformation
    query.argtypes = [wintypes.ULONG, wintypes.LPVOID, wintypes.ULONG, ctypes.POINTER(wintypes.ULONG)]
    query.restype = wintypes.LONG
    data = ctypes.create_string_buffer(32)
    used = wintypes.ULONG()
    status = query(90, data, len(data), ctypes.byref(used))
    identifier = data.raw[:16]
    if status != 0 or used.value != len(data) or not any(identifier):
        raise OSError("Windows boot identity unavailable")
    return identifier.hex()


def _is_uuid(value):
    try:
        parsed = UUID(value)
        return str(parsed) == value and parsed.int != 0
    except (ValueError, TypeError, AttributeError):
        return False


def receipt_matches(receipt, owner, marker, boot):
    if not all(isinstance(record, dict) for record in (receipt, owner, marker)):
        return False
    if set(receipt) != FIELDS or type(receipt["version"]) is not int or receipt["version"] != 1:
        return False
    if (owner.get("service") != "website_inference" or marker.get("service") != "website_inference"
            or marker.get("state") != "dispatch_pending"
            or not isinstance(boot, str) or not re.fullmatch(r"[a-f0-9]{32}", boot)
            or receipt["boot"] != boot or receipt["result"] != "dispatch_outcome_unknown"
            or not isinstance(receipt["graph_hash"], str)
            or not re.fullmatch(r"[a-f0-9]{64}", receipt["graph_hash"])
            or not _is_uuid(receipt["dispatch_token"])):
        return False
    pid = owner.get("pid")
    created = owner.get("process_creation")
    if (type(pid) is not int or not 0 < pid <= 0xffffffff or type(receipt["pid"]) is not int
            or not isinstance(created, str) or not re.fullmatch(r"[0-9]{17,18}", created)
            or not all(_is_uuid(marker.get(key)) for key in ("lease_token", "instance", "request_id"))):
        return False
    return (
        receipt["pid"] == pid and receipt["process_creation"] == created == marker.get("process_creation")
        and receipt["lease_token"] == owner.get("token") == marker["lease_token"]
        and receipt["instance"] == owner.get("instance") == marker["instance"]
        and receipt["request_id"] == marker["request_id"]
    )


def make_receipt(owner, marker, dispatch_token, graph_hash, boot):
    receipt = {
        "version": 1, "boot": boot, "pid": owner["pid"], "process_creation": owner["process_creation"],
        "lease_token": owner["token"], "instance": owner["instance"], "request_id": marker["request_id"],
        "dispatch_token": dispatch_token, "graph_hash": graph_hash, "result": "dispatch_outcome_unknown",
    }
    if not receipt_matches(receipt, owner, marker, boot):
        raise ValueError("native unknown receipt does not match the original lease")
    return receipt


def witness_record(receipt):
    encoded = json.dumps(receipt, separators=(",", ":"), sort_keys=True).encode("ascii")
    return {"version": 1, "receipt_sha256": sha256(encoded).hexdigest(),
            "boot": receipt["boot"], "pid": receipt["pid"], "process_creation": receipt["process_creation"]}
