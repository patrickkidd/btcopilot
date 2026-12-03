import threading
from types import SimpleNamespace

from btcopilot import gunicornconf


def test_an_aborted_worker_writes_the_stack_of_every_thread(capfd):
    # R-1000
    entered, leave = threading.Event(), threading.Event()

    def serving_the_event_stream():
        entered.set()
        leave.wait()

    thread = threading.Thread(target=serving_the_event_stream)
    thread.start()
    entered.wait()
    gunicornconf.worker_abort(SimpleNamespace(pid=4242))
    leave.set()
    thread.join()
    err = capfd.readouterr().err
    assert "4242" in err
    assert "serving_the_event_stream" in err
    assert "test_an_aborted_worker_writes_the_stack_of_every_thread" in err
