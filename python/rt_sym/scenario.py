"""Replay a saved scenario and check its accepted outputs."""

import argparse
from pathlib import Path

from . import Client, ClientError, Scenario


def _exit_code(reports):
    if any(not report["complete"] or "reason" in report for report in reports):
        return 2
    checks = [check for report in reports for check in report["checks"]]
    if any(check["status"] == "inconclusive" or "reason" in check for check in checks):
        return 2
    if any(check["status"] == "fail" for check in checks):
        return 1
    if all(check["status"] == "not_exercised" for check in checks):
        return 3
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="saved scenario JSON")
    endpoint = parser.add_mutually_exclusive_group(required=True)
    endpoint.add_argument("--base-url", help="HTTP server origin")
    endpoint.add_argument("--socket-path", help="Unix-domain socket path")
    parser.add_argument("--report", type=Path, help="save the text report in a separate file")
    args = parser.parse_args()

    try:
        scenario = Scenario.load(args.file)
        if args.report and args.report.exists() and args.file.samefile(args.report):
            raise ValueError("the report must be separate from the scenario file")
        client = Client(base_url=args.base_url, socket_path=args.socket_path)
        reports = client.run_scenario(scenario)
        text = "".join(report["text"] for report in reports)
        if args.report:
            args.report.write_bytes(text.encode("utf-8"))
        print(text, end="")
    except (ClientError, OSError, ValueError, RecursionError) as error:
        parser.exit(2, f"{error}\n")
    return _exit_code(reports)


if __name__ == "__main__":
    raise SystemExit(main())
