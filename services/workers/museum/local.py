"""One bounded local subprocess invocation for the development-only route."""
import json
import sys
from .runtime import generate

if __name__ == '__main__':
    data = sys.stdin.read(4097)
    if len(data) > 4096:
        raise ValueError('Request is too large')
    print(json.dumps(generate(json.loads(data))))
