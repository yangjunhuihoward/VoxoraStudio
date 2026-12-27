import json
import logging
import socket
import sys

from threading import Thread
from pathlib import Path
import uvicorn
from api import create_app
from registry import Registry
from security import TOKEN, configure_logs
from storage import Storage, data_root

log = logging.getLogger("voxora")


def serve(owner, output, root: Path, port: int = 0):
    bootstrap = json.loads(owner.readline(1024))
    token = bootstrap["token"]
    if not isinstance(token, str) or not TOKEN.fullmatch(token):
        raise ValueError("Invalid backend session")
    # Reserve the port with the same socket Uvicorn will serve on.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", port))
        storage = Storage(root, direct=True)
        configure_logs(storage.paths["logs"])
        log.info("storage.initialized")
        registry = Registry.load(storage.paths["settings"])
        config = uvicorn.Config(create_app(token, storage, registry, production_enabled=True), log_config=None, access_log=False,
                                proxy_headers=False, timeout_graceful_shutdown=2, ws="none")
        server = uvicorn.Server(config)

        def watch_owner():
            owner.read()
            server.should_exit = True

        Thread(target=watch_owner, daemon=True).start()
        print(json.dumps({"port": listener.getsockname()[1]}), file=output, flush=True)
        log.info("backend.start")
        try:
            server.run(sockets=[listener])
        finally:
            log.info("backend.shutdown")


if __name__ == "__main__":
    try:
        serve(sys.stdin, sys.stdout, data_root())
    except (OSError, ValueError, KeyError) as exc:
        log.error("backend.startup_failed type=%s", type(exc).__name__)
        raise SystemExit(1) from None
