import faulthandler
import sys
from datetime import datetime, timezone


def worker_abort(worker):
    print(f"worker {worker.pid} stalled at {datetime.now(timezone.utc).isoformat()}, stacks of all threads:", file=sys.stderr, flush=True)
    faulthandler.dump_traceback(file=sys.stderr, all_threads=True)
