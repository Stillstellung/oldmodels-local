"""Author-published Caffe networks; measured full-file accession SHA-256 pins."""
PLACES_REVISION = '8a953ed56438726dc98bdef3796d042e7f1f171e'
PLACES_MEAN_SHA256 = 'b14536a69d62eb63c11f175205060b1cbb601b64bc5c6730222554b2e28f6fd7'
# Spatial channel means independently decoded from the pinned Caffe BlobProto.
PLACES_MEAN_BGR = [104.0510072177276, 112.51448910834733, 116.67603893449996]
NETWORKS = {
    'places365-googlenet': {
        'filename': 'googlenet_places365.caffemodel', 'checkpoint_bytes': 45725281,
        'checkpoint_sha256': 'be626c872e5e755d62049df0fff77a3b9709f839b75b1c6945cfc11d96df668e',
        'prototxt_filename': 'deploy_googlenet_places365.prototxt',
        'prototxt_sha256': '4d116282e2e8a6ef32e32a7453505c041d58c30368eaaff3663fab5d6e5e5b4e',
    },
    'places365-alexnet': {
        'filename': 'alexnet_places365.caffemodel', 'checkpoint_bytes': 233456450,
        'checkpoint_sha256': 'e87ab1ecd28d9f5c4080b58cff04844fb5ecd755420cc473d82c4d8da6977612',
        'prototxt_filename': 'deploy_alexnet_places365.prototxt',
        'prototxt_sha256': '55e81deff3ec786e91e81e23001c18685ee919d392873670e501b484b88d0d04',
    },
}

EXTRA_NETWORKS = {'bvlc-alexnet': {'filename': 'bvlc_alexnet.caffemodel',
                  'checkpoint_bytes': 243862414,
                  'checkpoint_sha256': '4bff209a9837298157915ef50a4831a59636a6ca1a6b8ebacd990c3a5f3053e0',
                  'prototxt_filename': 'bvlc-alexnet-deploy.prototxt',
                  'prototxt_sha256': 'b564ba76416b4ac1e062c6621cbd80d9c19304ba152d9d791c75870f3182c4fa',
                  'mean_filename': 'ilsvrc_2012_mean.npy',
                  'mean_sha256': '97eefba7e046ee097121ad18564329636d2f9c153b748c7313653cae8594a149',
                  'mean_bgr': [104.0069879317889, 116.66876761696767, 122.6789143406786],
                  'source_url': 'http://dl.caffe.berkeleyvision.org/bvlc_alexnet.caffemodel',
                  'source_revision': '9b891540183ddc834a02b2bd81b31afae71b2153',
                  'source_bundle_sha256': None},
 'places205-alexnet': {'filename': 'places205CNN_iter_300000_upgraded.caffemodel',
                       'checkpoint_bytes': 230833938,
                       'checkpoint_sha256': 'd68692063de250d6a4f07780656179e818d32f5ec42bc614b5e42a321de80070',
                       'prototxt_filename': 'places205CNN_deploy_upgraded.prototxt',
                       'prototxt_sha256': 'cd13486e5afab09ab2b421a201bee61595f01a983dccb06e5f13e3e6fd08cb68',
                       'mean_filename': 'places205CNN_mean.binaryproto',
                       'mean_sha256': 'ea10f1467a760b2ed8a729c3273f2fe31923fb8c506e9c00f1503cc462046048',
                       'mean_bgr': [104.92972906422801, 113.25471068604384, 116.20969209889881],
                       'source_url': 'http://places.csail.mit.edu/model/placesCNN_upgraded.tar.gz',
                       'source_revision': 'author-published placesCNN_upgraded bundle; local SHA256 '
                                          'accession',
                       'source_bundle_sha256': 'e846a9485ff92228aedd91a9154328d70b06c8e3820750c67b292e7ca248c250'},
 'imagenet-vgg16': {'filename': 'VGG_ILSVRC_16_layers.caffemodel',
                    'checkpoint_bytes': 553432081,
                    'checkpoint_sha256': 'a6196bc498e45ea4cb2637114ae8db9410cf1556fd60a55ae93272371beba197',
                    'prototxt_filename': 'VGG_ILSVRC_16_layers_deploy.prototxt',
                    'prototxt_sha256': '9fdb04e3f5b9224af473e82441b05b76368dfa6dc841e80655303823e9770962',
                    'mean_filename': 'vgg16-mean-source.md',
                    'mean_sha256': 'd3c8d096c60cd757a5e2da88c6efabca9aaa0b329124b6f13eb00762b3f79c01',
                    'mean_source_revision': '48b3bf517bb5685d45e81a66f66cc48873bf5204',
                    'mean_bgr': [103.939, 116.779, 123.68],
                    'source_url': 'http://www.robots.ox.ac.uk/~vgg/software/very_deep/caffe/VGG_ILSVRC_16_layers.caffemodel',
                    # The Oxford host is alive but serves at about 1 kB/s, which is
                    # 527 MB in roughly a week. Tried first anyway, then this
                    # Wayback snapshot, which returns exactly the pinned byte count.
                    # Equivalence is not assumed: the SHA-256 below still gates it,
                    # which is the same standard the pix2pix facades snapshot meets.
                    'mirror_url': 'https://web.archive.org/web/2019id_/http://www.robots.ox.ac.uk/~vgg/software/very_deep/caffe/VGG_ILSVRC_16_layers.caffemodel',
                    'source_revision': '0067c9b32f60362c74f4c445a080beed06b07eb3',
                    'prototxt_url': 'https://gist.githubusercontent.com/ksimonyan/211839e770f7b538e2d8/raw/0067c9b32f60362c74f4c445a080beed06b07eb3/VGG_ILSVRC_16_layers_deploy.prototxt',
                    'mean_url': 'https://gist.githubusercontent.com/ksimonyan/211839e770f7b538e2d8/raw/48b3bf517bb5685d45e81a66f66cc48873bf5204/readme.md',
                    'graph_policy': 'truncate-after-selected-convolution; input-batch-1',
                    'supported_sizes': [512]},
 'imagenet-vgg19': {'filename': 'VGG_ILSVRC_19_layers.caffemodel',
                    'checkpoint_bytes': 574671192,
                    'checkpoint_sha256': '31b4c627c40c6ee151325f079b7ac557fddbd1f79af932888796127a4f4f6954',
                    'prototxt_filename': 'VGG_ILSVRC_19_layers_deploy.prototxt',
                    'prototxt_sha256': 'e7c9da46d837dd91049ddab46a57933a488e3d8a42162cdef51ab1edeff99725',
                    'mean_filename': 'vgg19-mean-source.md',
                    'mean_sha256': '524dfc537f179aaaaaffb02802a23762e2ec9439f34dd7e9bf41edea606997db',
                    'mean_source_revision': 'c84fb636d35d5372870057a519e1d1e58e99e13e',
                    'mean_bgr': [103.939, 116.779, 123.68],
                    'source_url': 'http://www.robots.ox.ac.uk/~vgg/software/very_deep/caffe/VGG_ILSVRC_19_layers.caffemodel',
                    # The Oxford host is alive but serves at about 1 kB/s, which is
                    # 548 MB in roughly a week. Tried first anyway, then this
                    # Wayback snapshot, which returns exactly the pinned byte count.
                    # Equivalence is not assumed: the SHA-256 below still gates it,
                    # which is the same standard the pix2pix facades snapshot meets.
                    'mirror_url': 'https://web.archive.org/web/2019id_/http://www.robots.ox.ac.uk/~vgg/software/very_deep/caffe/VGG_ILSVRC_19_layers.caffemodel',
                    'source_revision': 'f02f8769e64494bcd3d7e97d5d747ac275825721',
                    'prototxt_url': 'https://gist.githubusercontent.com/ksimonyan/3785162f95cd2d5fee77/raw/f02f8769e64494bcd3d7e97d5d747ac275825721/VGG_ILSVRC_19_layers_deploy.prototxt',
                    'mean_url': 'https://gist.githubusercontent.com/ksimonyan/3785162f95cd2d5fee77/raw/c84fb636d35d5372870057a519e1d1e58e99e13e/readme.md',
                    'graph_policy': 'truncate-after-selected-convolution; input-batch-1',
                    'supported_sizes': [512]}}
NETWORKS.update(EXTRA_NETWORKS)


def extra_inventory(network_id, spec):
    """The per-network inventory runtime.py refuses to load a network without.

    Lifted out of modal_worker.py's local-only block so that a Dockerfile can
    write the identical file; modal_worker.py calls it too, so the bytes stay the
    same on both providers.
    """
    import json
    credit = ('BVLC AlexNet / Evan Shelhamer' if network_id == 'bvlc-alexnet'
              else 'Oxford VGG / Simonyan and Zisserman' if network_id.startswith('imagenet-vgg')
              else 'MIT Places205 / Bolei Zhou et al.')
    return json.dumps({'network_id': network_id,
        'checkpoint_sha256': spec['checkpoint_sha256'], 'checkpoint_bytes': spec['checkpoint_bytes'],
        'checkpoint_source': spec['source_url'], 'prototxt_sha256': spec['prototxt_sha256'],
        'network_code_revision': spec['source_revision'], 'mean_sha256': spec['mean_sha256'],
        'mean_bgr': spec['mean_bgr'], 'network_credit': credit}, indent=2)


#: (staged name, name runtime.py looks for, expected digest) per extra network.
#: The prototxt is renamed on the way in, which is why this is a table and not a
#: copy of the directory.
def _extra_files(spec):
    return ((spec['filename'], spec['filename'], spec['checkpoint_sha256']),
            (spec['prototxt_filename'], 'deploy.prototxt', spec['prototxt_sha256']),
            (spec['mean_filename'], spec['mean_filename'], spec['mean_sha256']))


def stage_places():
    import hashlib
    import json
    from pathlib import Path
    import urllib.request
    root = Path('/opt/deepdream-model')
    def fetch(url, cap, expected):
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read(cap + 1)
        if not data or len(data) > cap or hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Places artifact integrity failure')
        return data
    base = 'https://raw.githubusercontent.com/CSAILVision/places365/' + PLACES_REVISION + '/'
    mean = fetch(base + 'places365CNN_mean.binaryproto', 786446, PLACES_MEAN_SHA256)
    for network_id, spec in NETWORKS.items():
        if network_id not in ('places365-googlenet', 'places365-alexnet'):
            continue
        destination = root / network_id
        destination.mkdir(parents=True, exist_ok=True)
        url = 'http://places2.csail.mit.edu/models_places365/' + spec['filename']
        checkpoint = fetch(url, spec['checkpoint_bytes'], spec['checkpoint_sha256'])
        if len(checkpoint) != spec['checkpoint_bytes']:
            raise ValueError('Places checkpoint byte count mismatch')
        prototxt = fetch(base + spec['prototxt_filename'], 100000, spec['prototxt_sha256'])
        (destination / spec['filename']).write_bytes(checkpoint)
        (destination / 'deploy.prototxt').write_bytes(prototxt)
        (destination / 'places365CNN_mean.binaryproto').write_bytes(mean)
        (destination / 'inventory.json').write_text(json.dumps({
            'network_id': network_id, 'checkpoint_sha256': spec['checkpoint_sha256'],
            'checkpoint_bytes': spec['checkpoint_bytes'], 'checkpoint_source': url,
            'prototxt_sha256': spec['prototxt_sha256'], 'network_code_revision': PLACES_REVISION,
            'mean_sha256': PLACES_MEAN_SHA256, 'mean_bgr': PLACES_MEAN_BGR,
            'network_credit': 'Bolei Zhou et al., MIT Places365; pretrained weights CC BY',
        }, indent=2))
