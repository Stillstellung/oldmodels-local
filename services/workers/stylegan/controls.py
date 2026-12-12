"""Original StyleGAN W-space controls, compatible with the recovered Python3.6."""
import math

PRESET_ID = 'ffhq-1024-controls-v2'
POLICY_VERSION = 'stylegan-controls-v2'
MIX_RANGES = {'coarse': (0, 4), 'middle': (4, 8), 'fine': (8, 18)}
FINE_NOISE_INDICES = tuple(range(8, 18))
DEFAULT_PARAMETERS = {'model_id': 'stylegan', 'width': 1024, 'height': 1024, 'image_count': 1,
    'mode': 'single', 'secondary_seed': 0, 'mix_scale': 'coarse', 'blend_amount': 0.0,
    'truncation_psi': 0.7, 'truncation_cutoff': 8, 'noise_seed': None, 'randomize_noise': False}
DEVIATIONS = [
    'Original TF1 mapping/synthesis controls; recovered environment remains a reconstruction',
    'Mix uses primary W as base and secondary W at author coarse0:4/middle4:8/fine8:18 ranges',
    'Blend linearly interpolates mapped W before first-eight-layer truncation; not a pixel crossfade',
    'Noise seed replaces only saved noise8..17 with NumPy RandomState(seed) float32 normals; coarse noise0..7 stays saved',
    'Single mode uses the existing Gs.run path; psi0.7 and null noise retain the v1 operations',
]


def uint32(value):
    return type(value) is int and 0 <= value <= 4294967295


def validate_parameters(value):
    if not isinstance(value, dict) or set(value) != set(DEFAULT_PARAMETERS):
        raise ValueError('Invalid StyleGAN control fields')
    for key in ('model_id', 'width', 'height', 'image_count', 'truncation_cutoff', 'randomize_noise'):
        expected = DEFAULT_PARAMETERS[key]
        if type(value[key]) is not type(expected) or value[key] != expected:
            raise ValueError('Invalid fixed StyleGAN parameter: ' + key)
    if not isinstance(value['mode'], str) or not isinstance(value['mix_scale'], str) or value['mode'] not in ('single', 'mix', 'blend') or value['mix_scale'] not in MIX_RANGES:
        raise ValueError('Invalid StyleGAN mode or layer scale')
    if not uint32(value['secondary_seed']) or (value['noise_seed'] is not None and not uint32(value['noise_seed'])):
        raise ValueError('StyleGAN secondary/noise seeds must be uint32')
    for key in ('blend_amount', 'truncation_psi'):
        if type(value[key]) not in (int, float) or not math.isfinite(value[key]) or not 0 <= value[key] <= 1:
            raise ValueError('Invalid StyleGAN bounded control: ' + key)
    return value


def compose_styles(primary, secondary, average, parameters, np):
    """Compose mapped W tensors and the original first-eight-layer truncation."""
    validate_parameters(parameters)
    if primary.shape != (1, 18, 512) or average.shape != (512,) or not np.isfinite(primary).all() or not np.isfinite(average).all():
        raise ValueError('Unexpected or nonfinite StyleGAN mapping shape')
    styles = primary.copy()
    if parameters['mode'] != 'single':
        if secondary is None or secondary.shape != primary.shape or not np.isfinite(secondary).all():
            raise ValueError('Invalid secondary mapping')
        if parameters['mode'] == 'mix':
            start, end = MIX_RANGES[parameters['mix_scale']]
            styles[:, start:end, :] = secondary[:, start:end, :]
        else:
            amount = parameters['blend_amount']
            # Preserve exact endpoint arrays; intermediate values are W-space lerp.
            if amount == 1: styles = secondary.copy()
            elif amount != 0: styles = primary + (secondary - primary) * np.float32(amount)
    if parameters['truncation_psi'] != 1:
        coefficients = np.ones((1, 18, 1), dtype=np.float32)
        coefficients[:, :8, :] = np.float32(parameters['truncation_psi'])
        styles = average + (styles - average) * coefficients
    return styles.astype(np.float32, copy=False)


def fine_noise_values(named_shapes, seed, np):
    if not uint32(seed): raise ValueError('Invalid noise seed')
    expected = ['noise%d' % index for index in range(18)]
    if sorted(named_shapes, key=lambda name: int(name[5:])) != expected:
        raise ValueError('Expected original eighteen saved noise maps')
    rng = np.random.RandomState(seed)
    values = {}
    for index in FINE_NOISE_INDICES:
        name = 'noise%d' % index
        shape = list(named_shapes[name])
        resolution = 2 ** (index // 2 + 2)
        if shape != [1, 1, resolution, resolution]: raise ValueError('Unexpected original noise map shape')
        values[name] = rng.randn(*shape).astype(np.float32)
    return values


def generate_controlled(generator, seed, parameters, np, tflib):
    validate_parameters(parameters)
    latent = np.random.RandomState(seed).randn(1, generator.input_shape[1])
    details = {'mode': parameters['mode'], 'style_space': 'mapped W',
               'primary_seed': seed, 'secondary_seed_used': parameters['secondary_seed'] if parameters['mode'] != 'single' else None,
               'mix_layer_indices': list(range(*MIX_RANGES[parameters['mix_scale']])) if parameters['mode'] == 'mix' else [],
               'blend_amount_used': parameters['blend_amount'] if parameters['mode'] == 'blend' else None,
               'noise_layer_indices': list(FINE_NOISE_INDICES) if parameters['noise_seed'] is not None else [],
               'noise_policy': 'saved original noise' if parameters['noise_seed'] is None else 'seeded fine noise; coarse maps saved'}
    if parameters['noise_seed'] is not None:
        variables = {name: var for name, var in generator.components.synthesis.vars.items() if name.startswith('noise')}
        values = fine_noise_values({name: var.shape.as_list() for name, var in variables.items()}, parameters['noise_seed'], np)
        tflib.set_vars({variables[name]: array for name, array in values.items()})
    transform = dict(func=tflib.convert_images_to_uint8, nchw_to_nhwc=True)
    if parameters['mode'] == 'single':
        # Keep original v1 numerical path, RNG, dtype and transform exactly.
        images = generator.run(latent, None, truncation_psi=parameters['truncation_psi'], truncation_cutoff=8,
                               randomize_noise=False, output_transform=transform)
    else:
        secondary_latent = np.random.RandomState(parameters['secondary_seed']).randn(1, generator.input_shape[1])
        primary = generator.components.mapping.run(latent, None)
        secondary = generator.components.mapping.run(secondary_latent, None)
        styles = compose_styles(primary, secondary, generator.get_var('dlatent_avg'), parameters, np)
        tflib.set_vars({generator.components.synthesis.find_var('lod'): generator.get_var('lod')})
        images = generator.components.synthesis.run(styles, randomize_noise=False, output_transform=transform)
    return images, details
