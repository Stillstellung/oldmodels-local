"""Small, credential-free Healthchecks.io ping client for the Modal scheduler."""
import re
import urllib.request
from urllib.parse import urlsplit, urlunsplit

_UUID = re.compile(r"^/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)


class HealthcheckConfigurationError(ValueError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise RuntimeError("redirect refused")


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirect)


def open_no_redirect(request, *, timeout):
    return _NO_REDIRECT_OPENER.open(request, timeout=timeout)


def validate_ping_url(value):
    """Return a safe base URL, accepting only an exact hc-ping.com UUID URL."""
    if not isinstance(value, str) or not value:
        raise HealthcheckConfigurationError("missing Healthchecks ping URL")
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or parsed.netloc != "hc-ping.com" or
            parsed.username or parsed.password or parsed.query or parsed.fragment or
            not _UUID.fullmatch(parsed.path)):
        raise HealthcheckConfigurationError("invalid Healthchecks ping URL")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def validate_health_url(value, *, expected_netloc=None):
    if not isinstance(value, str) or not value:
        raise HealthcheckConfigurationError("missing health URL")
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or (expected_netloc and parsed.netloc != expected_netloc) or
            parsed.username or parsed.password or parsed.query or parsed.fragment or
            not parsed.hostname or parsed.path == "/api/internal/health" or
            not parsed.path.endswith("/api/internal/health")):
        raise HealthcheckConfigurationError("invalid health URL")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def ping(url, *, failed=False, opener=open_no_redirect):
    """Send only a success/failure signal; exceptions intentionally contain no URL."""
    target = url + ("/fail" if failed else "")
    try:
        request = urllib.request.Request(target, method="GET")
        with opener(request, timeout=10) as response:
            if not (200 <= response.status < 300):
                raise RuntimeError("unexpected Healthchecks response")
    except Exception as error:
        raise RuntimeError("Healthchecks ping unavailable") from None
