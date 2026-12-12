"""Original StyleGAN controls adapted to the author's LSUN network resolutions."""
import json
from pathlib import Path
try:
    from . import controls
except ImportError:
    import controls

POLICY_VERSION = 'stylegan-domains-v3'
PRESETS = {'stylegan-cats-controls-v3': ('cats', 256, 256, 14),
           'stylegan-bedrooms-controls-v3': ('bedrooms', 256, 256, 14),
           'stylegan-cars-controls-v3': ('cars', 512, 384, 16)}


def validate_parameters(parameters, preset_id):
    if preset_id not in PRESETS or not isinstance(parameters, dict): raise ValueError('Unknown domain')
    domain, width, height, layers = PRESETS[preset_id]
    if parameters.get('domain') != domain or type(parameters.get('width')) is not int or type(parameters.get('height')) is not int or parameters['width'] != width or parameters['height'] != height:
        raise ValueError('Wrong domain dimensions')
    legacy = dict(parameters)
    del legacy['domain']
    legacy.update(width=1024, height=1024)
    controls.validate_parameters(legacy)
    return layers


def generate_controlled(generator, seed, parameters, preset_id, np, tflib):
    layers = validate_parameters(parameters, preset_id)
    ranges = {'coarse': (0, 4), 'middle': (4, 8), 'fine': (8, layers)}
    fine = list(range(8, layers))
    latent = np.random.RandomState(seed).randn(1, 512)
    details = {'mode': parameters['mode'], 'style_space': 'mapped W', 'primary_seed': seed,
        'secondary_seed_used': parameters['secondary_seed'] if parameters['mode'] != 'single' else None,
        'mix_layer_indices': list(range(*ranges[parameters['mix_scale']])) if parameters['mode'] == 'mix' else [],
        'blend_amount_used': parameters['blend_amount'] if parameters['mode'] == 'blend' else None,
        'noise_layer_indices': fine if parameters['noise_seed'] is not None else [],
        'noise_policy': 'saved original noise' if parameters['noise_seed'] is None else 'seeded fine noise; coarse maps saved'}
    if parameters['noise_seed'] is not None:
        variables = {name: var for name, var in generator.components.synthesis.vars.items() if name.startswith('noise')}
        if set(variables) != {'noise%d' % i for i in range(layers)}: raise ValueError('Unexpected noise maps')
        rng = np.random.RandomState(parameters['noise_seed'])
        values = {}
        for i in fine:
            var = variables['noise%d' % i]
            resolution = 2 ** (i // 2 + 2)
            shape = [1, 1, resolution, resolution]
            if var.shape.as_list() != shape: raise ValueError('Unexpected noise shape')
            values[var] = rng.randn(*shape).astype(np.float32)
        tflib.set_vars(values)
    transform = dict(func=tflib.convert_images_to_uint8, nchw_to_nhwc=True)
    if parameters['mode'] == 'single':
        images = generator.run(latent, None, truncation_psi=parameters['truncation_psi'], truncation_cutoff=8,
            randomize_noise=False, output_transform=transform)
    else:
        secondary_latent = np.random.RandomState(parameters['secondary_seed']).randn(1, 512)
        first = generator.components.mapping.run(latent, None)
        second = generator.components.mapping.run(secondary_latent, None)
        average = generator.get_var('dlatent_avg')
        if first.shape != (1, layers, 512) or second.shape != first.shape or average.shape != (512,) or not all(np.isfinite(a).all() for a in [first, second, average]):
            raise ValueError('Unexpected domain mapping')
        mixed = first.copy()
        if parameters['mode'] == 'mix':
            start, end = ranges[parameters['mix_scale']]
            mixed[:, start:end] = second[:, start:end]
        elif parameters['blend_amount'] == 1: mixed = second.copy()
        elif parameters['blend_amount'] != 0: mixed = first + (second - first) * np.float32(parameters['blend_amount'])
        coefficients = np.ones((1, layers, 1), dtype=np.float32)
        coefficients[:, :8] = np.float32(parameters['truncation_psi'])
        mixed = (average + (mixed - average) * coefficients).astype(np.float32, copy=False)
        tflib.set_vars({generator.components.synthesis.find_var('lod'): generator.get_var('lod')})
        images = generator.components.synthesis.run(mixed, randomize_noise=False, output_transform=transform)
    # The author's cars figure crops away the 64px top/bottom training padding.
    if parameters['domain'] == 'cars': images = images[:, 64:448, :, :]
    return images, details
