from services.workers.media_controls import validate as check


def validate(request):
    if isinstance(request, dict) and request.get('model') not in ('text2video-zero', 'modelscope'):
        raise ValueError('Unknown short video model')
    return check(request, 'video', None)
