"""Build-time-only acquisition and conversion of the locked original checkpoint."""
import hashlib
import json
from pathlib import Path
from urllib.request import Request, urlopen

SOURCE_COMMIT = '296780f3fa9a6426489d3a2380054190eb8020ae'
URL = f'https://github.com/soumith/lfs/raw/{SOURCE_COMMIT}/dcgan.torch/bedrooms_4_net_G.t7'
SHA256 = 'b1950fd39a6a9f311e25072a742e8e04a3fe3ad478e510d749afdcc23db23419'
BYTES = 14328096


def stage(root='/opt/dcgan'):
    import sys
    sys.path.insert(0, root)
    root = Path(root); root.mkdir(parents=True, exist_ok=True)
    source = root / 'bedrooms_4_net_G.t7'
    with urlopen(Request(URL, headers={'User-Agent': 'oldmodels-dcgan-stage'}), timeout=120) as response, source.open('wb') as output:
        while chunk := response.read(1024 * 1024): output.write(chunk)
    data = source.read_bytes()
    if len(data) != BYTES or hashlib.sha256(data).hexdigest() != SHA256: raise ValueError('DCGAN source identity mismatch')
    from convert import convert
    result = convert(source, root / 'netG.pt')
    (root / 'conversion.json').write_text(json.dumps(result, sort_keys=True))
    source.unlink()
