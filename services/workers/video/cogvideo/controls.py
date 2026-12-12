"""Original Chinese-prompt CogVideo request; no remote checkpoint selection."""
import math
import time


def validate(request, deadline=None):
    from services.workers.media_controls import validate as check
    request = check(request, 'video', 'cogvideo')
    if deadline is not None:
        now = time.time()
        if type(deadline) not in (int,float) or not math.isfinite(deadline) or not now < deadline <= now+610:
            raise ValueError('Invalid or expired CogVideo deadline')
    return request
