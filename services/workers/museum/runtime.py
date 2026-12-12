"""Native CPU inference from verified museum mirrors; no runtime network requests."""
import base64
import hashlib
import importlib.util
import io
import json
import os
import pickle
from pathlib import Path
import sys
import threading
import time

from .controls import validate
from .acquire import digest

HERE = Path(__file__).resolve().parent
LOCKS = json.loads((HERE / 'artifact-lock.json').read_text())
LOADED = {}
RUN_LOCK = threading.Lock()


class VocabularyReader(pickle.Unpickler):
    # These caption dictionaries contain plain Python values. Never allow pickle
    # globals or executable reducers, even for a pinned upstream vocabulary.
    def find_class(self, module, name):
        raise pickle.UnpicklingError('Vocabulary contains an unsupported global')


def module_from_file(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load(name, root):
    import torch
    key = (name, str(root))
    if key in LOADED:
        return LOADED[key]
    folder = root / name
    for item in LOCKS[name]['files']:
        path = folder / item['path']
        if path.stat().st_size != item['size'] or digest(path) != item['sha256']:
            raise ValueError('Checkpoint does not match the archive manifest')
    if name == 'aligndraw':
        definition = module_from_file('museum_aligndraw', folder / 'model.py')
        model = definition.AlignDRAW()
        model.load_state_dict(torch.load(folder / 'aligndraw_coco.pt', map_location='cpu', weights_only=True))
        with (folder / 'dictionary.pkl').open('rb') as stream:
            vocabulary = VocabularyReader(stream, encoding='latin1').load()
        result = (model.eval(), vocabulary)
    else:
        # AttnGAN imports its configuration by its original module name. Run it
        # in this dedicated worker process, never in the production model pool.
        vendor = HERE / 'vendor' / 'attngan_coco'
        if digest(vendor / 'miscc' / 'config.py') != LOCKS[name]['config_source']['sha256']:
            raise ValueError('AttnGAN configuration does not match the archive manifest')
        sys.path.insert(0, str(vendor))
        # GlobalAttention.py is imported from the verified checkpoint bundle.
        sys.path.insert(0, str(folder))
        from miscc.config import cfg
        cfg.CUDA = False
        cfg.GAN.GF_DIM, cfg.GAN.DF_DIM, cfg.GAN.R_NUM = 48, 96, 3
        cfg.GAN.Z_DIM, cfg.GAN.CONDITION_DIM = 100, 100
        cfg.TEXT.EMBEDDING_DIM, cfg.TEXT.WORDS_NUM = 256, 20
        cfg.TREE.BRANCH_NUM = 3
        definition = module_from_file('museum_attngan', folder / 'model.py')
        with (folder / 'captions.pickle').open('rb') as stream:
            captions = VocabularyReader(stream, encoding='latin1').load()
        vocabulary = captions[3]
        encoder = definition.RNN_ENCODER(len(vocabulary), nhidden=256)
        encoder.load_state_dict(torch.load(folder / 'text_encoder100.pth', map_location='cpu', weights_only=True))
        model = definition.G_NET()
        model.load_state_dict(torch.load(folder / 'coco_AttnGAN2.pth', map_location='cpu', weights_only=True))
        result = (model.eval(), vocabulary, encoder.eval())
    LOADED[key] = result
    return result


def generate(value, root=None):
    import numpy as np
    import torch
    from PIL import Image
    parameters = validate(value)
    root = Path(root or os.environ.get('OLD_MODELS_MUSEUM_BUNDLE', HERE / '.stage'))
    start = time.monotonic()
    name = parameters['model']
    # The old generators sample from PyTorch's process-global RNG.
    with RUN_LOCK, torch.inference_mode():
        torch.set_num_threads(2)
        loaded = load(name, root)
        torch.manual_seed(parameters['seed'])
        model, vocabulary = loaded[:2]
        words = parameters['prompt'].lower().replace('.', ' .').split() if name == 'aligndraw' else parameters['prompt'].lower().replace('.', ' ').replace(',', ' ').split()
        unknown = sorted({word for word in words if word not in vocabulary})
        if name == 'aligndraw':
            tokens = [vocabulary.get(word, vocabulary['UNK']) for word in words]
            output = model.generate(torch.tensor([tokens], dtype=torch.long))[0]
            array = (output.permute(1, 2, 0).numpy() * 255).clip(0, 255).astype(np.uint8)
        else:
            tokens = [vocabulary[word] for word in words if word in vocabulary]
            if not tokens:
                raise ValueError('None of these words are in the checkpoint vocabulary. Try everyday objects or scenes.')
            encoder = loaded[2]
            captions = torch.tensor([tokens], dtype=torch.long)
            word_embeddings, sentence = encoder(captions, torch.tensor([len(tokens)]), encoder.init_hidden(1))
            images, _, _, _ = model(torch.randn(1, 100), sentence, word_embeddings, captions == 0)
            array = ((images[-1][0].permute(1, 2, 0).numpy() + 1) * 127.5).clip(0, 255).astype(np.uint8)
        image = Image.fromarray(array)
        buffer = io.BytesIO()
        image.save(buffer, format='PNG')
    png = buffer.getvalue()
    return {'png': base64.b64encode(png).decode(), 'width': image.width, 'height': image.height,
            'unknown_words': unknown, 'receipt': {'model': name, 'parameters': parameters,
            'checkpoint_repo': LOCKS[name]['repo'], 'checkpoint_revision': LOCKS[name]['revision'],
            'fidelity': 'retrained-reconstruction' if name == 'aligndraw' else 'museum-mirror-of-author-weights',
            'runtime': 'museum-cpu-v1', 'torch_version': str(torch.__version__),
            'elapsed_seconds': round(time.monotonic() - start, 3),
            'sha256': hashlib.sha256(png).hexdigest(), 'native_width': image.width, 'native_height': image.height}}
