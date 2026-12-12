"""Bounded caption and seed inputs for the preserved museum adapters."""
MODELS = {'aligndraw': 32, 'attngan-coco': 256}


def validate(value):
    if not isinstance(value, dict) or set(value) != {'model', 'prompt', 'seed'}:
        raise ValueError('Expected a model, prompt and seed.')
    if not isinstance(value['model'], str) or value['model'] not in MODELS:
        raise ValueError('This model is not enabled for generation.')
    prompt = value['prompt']
    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 300 or len(prompt.split()) > 40:
        raise ValueError('Use a caption of up to 40 words and 300 characters.')
    if type(value['seed']) is not int or not 0 <= value['seed'] <= 4294967295:
        raise ValueError('Seed must be an integer between 0 and 4294967295.')
    return {**value, 'prompt': prompt.strip()}
