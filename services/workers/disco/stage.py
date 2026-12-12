"""Build-time public downloads, exact publisher SHA256 identity required."""
import concurrent.futures
import json
import os
from pathlib import Path
import time
import urllib.request
from integrity import ROOT, verify_file


def stage_public(root='/opt/models/disco', timeout=175):
    target = Path(root); target.mkdir(parents=True, exist_ok=True)
    expires = time.monotonic() + timeout
    entries = [{**a, 'path': a['filename'], 'sha256': a['expected_sha256']} for a in json.loads((ROOT / 'artifact-lock.json').read_text())['artifacts']]
    entries += [{**a, 'path': 'safety/' + a['path']} for a in json.loads((ROOT / 'safety-lock.json').read_text())['artifacts']]
    def download(entry):
        destination = target / entry['path']; destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_suffix(destination.suffix + '.part')
        try:
            if destination.is_file():
                return {'path': entry['path'], **verify_file(destination, entry['bytes'], entry['sha256'], expires)}
            count = 0
            with urllib.request.urlopen(entry['url'], timeout=min(60, max(1, expires - time.monotonic()))) as response, temporary.open('wb') as output:
                while chunk := response.read(4 * 1024 * 1024):
                    count += len(chunk)
                    if count > entry['bytes'] or time.monotonic() >= expires:
                        raise ValueError('Download exceeds pinned bounds')
                    output.write(chunk)
            checked = verify_file(temporary, entry['bytes'], entry['sha256'], expires)
            os.replace(temporary, destination); destination.chmod(0o444)
            return {'path': entry['path'], **checked, 'url': entry['url']}
        finally:
            temporary.unlink(missing_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        result = list(pool.map(download, entries))
    (target / 'download-receipt.json').write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    stage_public()
