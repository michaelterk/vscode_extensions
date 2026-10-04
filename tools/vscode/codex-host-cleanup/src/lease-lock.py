#!/usr/bin/python3

import errno
import fcntl
import json
import os
import signal
import stat
import sys
from typing import Optional, Tuple


def platform_supported() -> bool:
    if not hasattr(os, "pidfd_open") or not hasattr(signal, "pidfd_send_signal"):
        return False
    try:
        descriptor = os.pidfd_open(os.getpid(), 0)
    except OSError:
        return False
    os.close(descriptor)
    return True


def start_time_ticks(pid: int) -> str:
    with open(f"/proc/{pid}/stat", encoding="utf-8") as process_stat:
        value = process_stat.read()
    command_end = value.rfind(")")
    if command_end < 0:
        raise ValueError("malformed process stat")
    fields = value[command_end + 1 :].strip().split()
    if len(fields) < 20:
        raise ValueError("incomplete process stat")
    return fields[19]


def respond(status: str, reason: Optional[str] = None) -> None:
    value = {"status": status}
    if reason is not None:
        value["reason"] = reason
    sys.stdout.write(json.dumps(value, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def prepare_signal(command: dict) -> Tuple[Optional[int], Optional[str]]:
    try:
        pid = command["pid"]
        expected_start = command["startTimeTicks"]
        if not isinstance(pid, int) or not isinstance(expected_start, str):
            return None, "protocol-error"
        descriptor = os.pidfd_open(pid, 0)
    except (KeyError, TypeError, ValueError):
        return None, "protocol-error"
    except ProcessLookupError:
        return None, "process-exited"
    except PermissionError:
        return None, "permission-denied"
    except OSError:
        return None, "platform-prerequisite-unavailable"
    try:
        if start_time_ticks(pid) != expected_start:
            os.close(descriptor)
            return None, "target-changed"
    except (FileNotFoundError, ProcessLookupError):
        os.close(descriptor)
        return None, "process-exited"
    except (OSError, ValueError):
        os.close(descriptor)
        return None, "target-changed"
    return descriptor, None


def serve(descriptor: int) -> int:
    prepared_pidfd = None
    sys.stdout.write("READY\n")
    sys.stdout.flush()
    for line in sys.stdin:
        try:
            command = json.loads(line)
        except (json.JSONDecodeError, TypeError):
            respond("error", "protocol-error")
            continue
        operation = command.get("operation") if isinstance(command, dict) else None
        if operation == "prepare":
            if prepared_pidfd is not None:
                os.close(prepared_pidfd)
            prepared_pidfd, reason = prepare_signal(command)
            respond("prepared" if reason is None else "error", reason)
        elif operation == "cancel":
            if prepared_pidfd is not None:
                os.close(prepared_pidfd)
                prepared_pidfd = None
            respond("cancelled")
        elif operation == "commit":
            if prepared_pidfd is None:
                respond("error", "protocol-error")
                continue
            signal_fd = prepared_pidfd
            prepared_pidfd = None
            try:
                signal.pidfd_send_signal(signal_fd, signal.SIGTERM)
                respond("signaled")
            except ProcessLookupError:
                respond("error", "process-exited")
            except PermissionError:
                respond("error", "permission-denied")
            except OSError:
                respond("error", "platform-prerequisite-unavailable")
            finally:
                os.close(signal_fd)
        elif operation == "release":
            if prepared_pidfd is not None:
                os.close(prepared_pidfd)
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            respond("released")
            return 0
        else:
            respond("error", "protocol-error")
    if prepared_pidfd is not None:
        os.close(prepared_pidfd)
    return 0


def main() -> int:
    if len(sys.argv) == 2 and sys.argv[1] == "--check":
        return 0 if platform_supported() else 4
    if len(sys.argv) != 2:
        return 64
    if not platform_supported():
        return 4
    try:
        descriptor = os.open(
            sys.argv[1],
            os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW,
            0o600,
        )
    except OSError:
        return 3
    try:
        metadata = os.fstat(descriptor)
        if (
            not stat.S_ISREG(metadata.st_mode)
            or metadata.st_uid != os.getuid()
            or metadata.st_mode & 0o077
        ):
            return 3
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN):
                return 2
            return 3
        return serve(descriptor)
    finally:
        os.close(descriptor)


if __name__ == "__main__":
    raise SystemExit(main())
