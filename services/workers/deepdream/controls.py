"""Closed CPU DeepDream controls; importable without Caffe or model weights."""
import math

NETWORK_LAYERS = {
    'imagenet-vgg16': ('conv3_3', 'conv4_3', 'conv5_3'),
    'imagenet-vgg19': ('conv3_4', 'conv4_4', 'conv5_4'),
    'bvlc-alexnet': ('conv3', 'conv4', 'conv5'),
    'places205-alexnet': ('conv3', 'conv4', 'conv5'),
    'bvlc-googlenet': ('inception_3b/output', 'inception_4c/output', 'inception_5a/output'),
    'places365-googlenet': ('inception_3b/output', 'inception_4c/output', 'inception_5a/output'),
    'places365-alexnet': ('conv3', 'conv4', 'conv5'),
}
DEFAULT_PARAMETERS = {
    'model_id': 'deepdream', 'width': 512, 'height': 512, 'image_count': 1,
    'network_id': 'bvlc-googlenet', 'iterations_per_octave': 10,
    'octaves': 4, 'octave_scale': 1.4, 'step_size': 1.5, 'jitter': 32,
    'end_layer': 'inception_4c/output',
}


def validate_parameters(value):
    if not isinstance(value, dict) or set(value) != set(DEFAULT_PARAMETERS):
        raise ValueError('Invalid DeepDream parameter fields')
    for key in ('model_id', 'image_count'):
        if type(value[key]) is not type(DEFAULT_PARAMETERS[key]) or value[key] != DEFAULT_PARAMETERS[key]:
            raise ValueError('Invalid fixed DeepDream parameter')
    if type(value['width']) is not int or type(value['height']) is not int or value['width'] not in (512, 1024) or value['height'] != value['width']:
        raise ValueError('DeepDream output must be square 512 or 1024 pixels')
    network = value['network_id']
    if not isinstance(network, str) or network not in NETWORK_LAYERS:
        raise ValueError('Unsupported DeepDream network')
    if network in ('imagenet-vgg16', 'imagenet-vgg19') and value['width'] != 512:
        raise ValueError('VGG DeepDream currently supports 512 pixels only')
    if not isinstance(value['end_layer'], str) or value['end_layer'] not in NETWORK_LAYERS[network]:
        raise ValueError('Layer does not belong to selected network')
    max_iterations = 5 if network.startswith('imagenet-vgg') else 20
    for key, low, high in (('iterations_per_octave', 1, max_iterations), ('octaves', 1, 4), ('jitter', 0, 32)):
        if type(value[key]) is not int or not low <= value[key] <= high:
            raise ValueError('Invalid DeepDream integer control')
    for key, low, high in (('octave_scale', 1.1, 1.8), ('step_size', 0.1, 3.0)):
        if type(value[key]) not in (int, float) or not math.isfinite(value[key]) or not low <= value[key] <= high:
            raise ValueError('Invalid DeepDream numeric control')
    return dict(value)
