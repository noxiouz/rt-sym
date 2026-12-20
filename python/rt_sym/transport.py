"""Standard-library HTTP transport for TCP and Unix-domain sockets."""

from __future__ import annotations

import http.client
import io
import json
import math
import os
import socket
import time
from typing import Optional, Union
from urllib.parse import urlsplit


class ClientError(Exception):
    """An error reported while using the simulation client."""


class TransportError(ClientError):
    """A request could not complete over the configured connection."""


class ProtocolError(ClientError):
    """The server returned an invalid HTTP API response."""


class ServerError(ClientError):
    """The server rejected a request with an HTTP error status."""

    def __init__(
        self, status: int, message: str, *, generation: Optional[int] = None,
    ) -> None:
        self.status = status
        self.generation = generation
        super().__init__(f"HTTP {status}: {message}")


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self._path)


def _bounded_timeout(timeout: float, deadline: Optional[float]) -> float:
    if deadline is None:
        return timeout
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("HTTP request deadline expired")
    return min(timeout, remaining)


class _DeadlineReader(io.RawIOBase):
    def __init__(self, sock: socket.socket, mode: str, timeout: float, deadline: float):
        self._socket = sock
        # The socket file keeps the descriptor alive if HTTPConnection detaches it.
        self._file = sock.makefile(mode, buffering=0)
        self._timeout = timeout
        self._deadline = deadline

    def readable(self) -> bool:
        return True

    def readinto(self, buffer) -> int:
        self._socket.settimeout(_bounded_timeout(self._timeout, self._deadline))
        return self._file.readinto(buffer)

    def close(self) -> None:
        try:
            self._file.close()
        finally:
            super().close()


class _DeadlineSocket:
    """Provide the deadline-aware socket file expected by HTTPResponse."""

    def __init__(self, sock: socket.socket, timeout: float, deadline: float) -> None:
        self._socket = sock
        self._timeout = timeout
        self._deadline = deadline

    def makefile(self, mode: str) -> io.BufferedReader:
        return io.BufferedReader(
            _DeadlineReader(self._socket, mode, self._timeout, self._deadline)
        )


class _Transport:
    def __init__(
        self,
        base_url: Optional[str],
        socket_path: Optional[Union[str, os.PathLike]],
        timeout: float,
    ) -> None:
        if (base_url is None) == (socket_path is None):
            raise ValueError("provide exactly one of base_url and socket_path")
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("request timeout must be finite and positive")
        self._timeout = timeout
        self._socket_path = None
        if socket_path is not None:
            if os.name != "posix" or not hasattr(socket, "AF_UNIX"):
                raise ValueError("socket_path is only supported on Unix")
            self._socket_path = os.fsdecode(socket_path)
            if not self._socket_path:
                raise ValueError("socket_path must not be empty")
        else:
            endpoint = urlsplit(base_url)
            if (
                endpoint.scheme not in ("http", "https")
                or not endpoint.hostname
                or endpoint.username is not None
                or endpoint.path not in ("", "/")
                or endpoint.query
                or endpoint.fragment
            ):
                raise ValueError("base_url must be an HTTP or HTTPS origin")
            self._host = endpoint.hostname
            self._port = endpoint.port
            self._connection = (
                http.client.HTTPSConnection
                if endpoint.scheme == "https"
                else http.client.HTTPConnection
            )

    def request(
        self,
        method: str,
        path: str,
        *,
        credential: Optional[str] = None,
        data: Optional[dict] = None,
        deadline: Optional[float] = None,
        compact_json: bool = False,
        timeout: Optional[float] = None,
    ) -> dict:
        if timeout is None:
            timeout = self._timeout
        request_timeout = _bounded_timeout(timeout, deadline)
        connection = (
            _UnixConnection(self._socket_path, request_timeout)
            if self._socket_path is not None
            else self._connection(self._host, self._port, timeout=request_timeout)
        )
        headers = {"Accept": "application/json"}
        body = None
        if credential is not None:
            headers["Authorization"] = f"Bearer {credential}"
        if data is not None:
            headers["Content-Type"] = "application/json"
            separators = (",", ":") if compact_json else None
            body = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=separators).encode("utf-8")

        try:
            if deadline is not None:
                connection.connect()
                connection.sock.settimeout(_bounded_timeout(timeout, deadline))
                connection.response_class = lambda sock, **kwargs: http.client.HTTPResponse(
                    _DeadlineSocket(sock, timeout, deadline), **kwargs
                )
            connection.request(method, path, body=body, headers=headers)
            with connection.getresponse() as response:
                status = response.status
                content = response.read()
        except (OSError, http.client.HTTPException) as error:
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError("HTTP request deadline expired") from error
            raise TransportError(f"{method} {path}: {error}") from error
        finally:
            connection.close()

        _bounded_timeout(timeout, deadline)
        try:
            payload = json.loads(content)
        except (ValueError, UnicodeError) as error:
            if not 200 <= status < 300:
                raise ServerError(status, "server returned a non-JSON error") from error
            raise ProtocolError("server returned invalid JSON") from error
        finally:
            _bounded_timeout(timeout, deadline)
        if not 200 <= status < 300:
            message = payload.get("error") if isinstance(payload, dict) else None
            generation = payload.get("generation") if isinstance(payload, dict) else None
            raise ServerError(
                status, message or "server rejected the request",
                generation=generation if type(generation) is int and generation >= 0 else None,
            )
        if not isinstance(payload, dict):
            raise ProtocolError("expected a JSON object")
        return payload
