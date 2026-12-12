from services.workers.media_controls import validate as check


def validate(request):
    return check(request, 'video', 'modelscope')
