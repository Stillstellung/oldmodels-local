"""Restore pinned extra-network files into ignored local staging, without training."""
import hashlib
import tarfile
from pathlib import Path
import urllib.request
from .networks import EXTRA_NETWORKS


def recover(destination=None):
    root=Path(destination or Path(__file__).resolve().parent.parent/'.stage/deepdream-extra')
    root.mkdir(parents=True,exist_ok=True)
    def fetch(url,name,expected,cap):
        target=root/name
        if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()==expected:
            return target
        with urllib.request.urlopen(url,timeout=120) as response:
            data=response.read(cap+1)
        if not data or len(data)>cap or hashlib.sha256(data).hexdigest()!=expected:
            raise ValueError('Publisher artifact failed bounded checksum verification: '+name)
        target.write_bytes(data)
        return target
    for network_id,spec in EXTRA_NETWORKS.items():
        if network_id.startswith('imagenet-vgg'):
            fetch(spec['source_url'],spec['filename'],spec['checkpoint_sha256'],spec['checkpoint_bytes'])
            fetch(spec['prototxt_url'],spec['prototxt_filename'],spec['prototxt_sha256'],100000)
            fetch(spec['mean_url'],spec['mean_filename'],spec['mean_sha256'],100000)
        elif network_id=='bvlc-alexnet':
            base='https://raw.githubusercontent.com/BVLC/caffe/'+spec['source_revision']+'/'
            fetch(spec['source_url'],spec['filename'],spec['checkpoint_sha256'],spec['checkpoint_bytes'])
            fetch(base+'models/bvlc_alexnet/deploy.prototxt',spec['prototxt_filename'],spec['prototxt_sha256'],100000)
            fetch(base+'python/caffe/imagenet/ilsvrc_2012_mean.npy',spec['mean_filename'],spec['mean_sha256'],2000000)
        else:
            path=fetch(spec['source_url'],'placesCNN_upgraded.tar.gz',spec['source_bundle_sha256'],220000000)
            with tarfile.open(path,'r:gz') as archive:
                for name,expected in [(spec['filename'],spec['checkpoint_sha256']),(spec['prototxt_filename'],spec['prototxt_sha256']),(spec['mean_filename'],spec['mean_sha256'])]:
                    target=root/name
                    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()==expected:
                        continue
                    member=archive.getmember(name)
                    if not member.isfile() or member.size>250000000:raise ValueError('Unexpected archive member')
                    data=archive.extractfile(member).read()
                    if hashlib.sha256(data).hexdigest()!=expected:raise ValueError('Archive member checksum mismatch')
                    (root/name).write_bytes(data)
        print(network_id+': checkpoint, definition and mean verified')

if __name__=='__main__':recover()
