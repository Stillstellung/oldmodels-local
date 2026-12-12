"""Fetch the three exact author-linked LSUN checkpoints, without deserializing."""
import json
from pathlib import Path
from stage import download

if __name__ == '__main__':
    root = Path('/opt/stylegan')
    manifest = json.loads((root / 'domains.json').read_text())
    for item in manifest['domains']:
        download(item['source_url'], root / (item['domain'] + '.pkl'),
                 item['weights_bytes'], item['weights_sha256'], 'drive.usercontent.google.com')
        print('Verified ' + item['domain'])
